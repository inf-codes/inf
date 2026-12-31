import {
  definePlugin,
  type HttpResponse,
  type Input,
  integer,
  type PluginContext,
  PluginError,
  type ProviderRequest,
  text,
} from "@inf.codes/plugin-sdk/server";
import {
  type Address,
  type Directory,
  identifier,
  isDirectory,
  isEntry,
  type Operation,
  record,
  type Status,
  uuid,
} from "./protocol.ts";

const directory = { scope: "profile", key: "directory" } as const;
const configured = { scope: "profile", key: "configured" } as const;
const secret = { set: "dots", key: "token" };
type Linked = Directory & { secretRevision: number; selected: string };
type Settings = {
  value: Linked | null;
  revision: number;
  token: boolean;
  secretRevision: number;
};

function invalid(): never {
  throw new PluginError(
    "dots_response",
    "Unexpected Dots response. Check the gateway and recent messages before sending again.",
  );
}
function missing(): never {
  throw new PluginError(
    "dots_setup",
    "Load your directory and select a Dot in Settings → Dots on this computer.",
  );
}
function stale(): never {
  throw new PluginError(
    "revision_conflict",
    "Dots settings changed. Reload them before continuing.",
  );
}

async function save(
  ctx: PluginContext,
  revision: number,
  value: Linked | null,
) {
  const result = await ctx.values.set({
    ...directory,
    expectedRevision: revision,
    value,
  });
  // The host reads only this Boolean when deciding which providers to offer.
  const flag = await ctx.values.get(configured);
  if ((await ctx.values.get(directory))?.revision !== result.revision) stale();
  if (flag?.value !== !!value?.selected) {
    await ctx.values.set({
      ...configured,
      value: !!value?.selected,
      expectedRevision: flag?.revision ?? 0,
    });
  }
}

async function settings(ctx: PluginContext, input?: Input): Promise<Settings> {
  const stored = await ctx.values.get(directory);
  const revision = stored?.revision ?? 0;
  if (input && revision !== integer(input, "expectedRevision")) stale();
  const key = await ctx.secrets.status(secret);
  const value = stored?.value;
  const state = {
    revision,
    token: key.configured,
    secretRevision: key.revision,
  };
  if (value == null) return { ...state, value: null };
  if (
    !record(value) ||
    !key.configured ||
    value.secretRevision !== key.revision ||
    typeof value.selected !== "string" ||
    !isDirectory(value)
  ) {
    await save(ctx, revision, null);
    if (input) stale();
    return { ...state, revision: revision + 1, value: null };
  }
  return { ...state, value: value as Linked };
}

function summary({ revision, token, value }: Settings): Status {
  return {
    revision,
    token,
    loaded: !!value,
    selected: value?.selected ?? "",
    dots:
      value?.dots.map(({ id, name, paused }) => ({ id, name, paused })) ?? [],
  };
}

function target(value: Linked | null, id: string): Address {
  if (!value) missing();
  const dot = value.dots.find((d) => d.id === id && !d.paused);
  if (!dot)
    throw new PluginError(
      "dots_unavailable",
      "That Dot is paused or unavailable. Refresh the directory in Settings → Dots.",
    );
  return { owner: value.owner, dot: dot.id, room: dot.room };
}

async function request(ctx: PluginContext, state: Settings, body: Operation) {
  if (!state.token)
    throw new PluginError(
      "dots_token",
      "Set dots/token in Settings → Secrets on the host computer.",
    );
  // A chat can outlive the account or token that authorized its request.
  // Check again on both sides of the network wait, including after a disconnect.
  const check = async () => {
    const snapshot = await settings(ctx);
    if (
      snapshot.revision !== state.revision ||
      snapshot.secretRevision !== state.secretRevision ||
      !snapshot.token
    )
      stale();
  };
  await check();
  let response: HttpResponse;
  try {
    response = await ctx.http.request({ endpoint: "dots", body });
    if (response.status !== 200)
      throw new PluginError(
        "http_status",
        `HTTPS endpoint returned ${response.status}`,
      );
  } catch (e) {
    if (e instanceof PluginError) {
      if (
        e.code === "secret_missing" ||
        e.code === "invalid_secret" ||
        (e.code === "http_status" && /\b(401|403|409)$/.test(e.message))
      ) {
        await save(ctx, state.revision, null);
        throw new PluginError(
          "dots_access",
          "The gateway denied access or the Dot changed. Check the account and reload the directory.",
        );
      }
      if (e.code === "permission_denied")
        throw new PluginError(
          "dots_endpoint",
          "This operation requires an authorized gateway pinned in the installed Dots package.",
        );
    }
    throw new PluginError(
      "dots_transport",
      body.op === "send"
        ? "Delivery is uncertain. Check recent messages before sending again."
        : body.op === "wait"
          ? "Your message was delivered. Check Settings → Dots for replies."
          : "Could not read Dots. Check the gateway and connection.",
    );
  }
  await check();
  return response.body;
}

// Inf retries create new turns. A remote delivery may have succeeded before
// cancellation or a lost ACK, so retries must not issue another POST.
async function direct(ctx: PluginContext, input: ProviderRequest) {
  const turn = await ctx.turns.get({ turnId: input.turnId });
  if (
    turn.status !== "running" ||
    turn.id !== input.turnId ||
    turn.providerId !== "inf.dots" ||
    input.providerId !== turn.providerId ||
    turn.chatId !== input.chatId ||
    turn.origin ||
    !uuid(input.turnId) ||
    !/^(?:device:[^/]+\/)?inf\.conversation$/.test(turn.initiator ?? "")
  ) {
    throw new PluginError(
      "dots_direct",
      "Only direct messages from Inf chat can be sent to a Dot.",
    );
  }
  if (turn.retryOf)
    throw new PluginError(
      "dots_retry",
      "Check recent messages in Settings → Dots. Send a new message only if needed.",
    );
  if (
    input.attachments?.length ||
    turn.attachments?.length ||
    input.text.length > 10000
  ) {
    throw new PluginError(
      "dots_text",
      "Send plain text up to 10,000 characters, without attachments.",
    );
  }
}

async function run(ctx: PluginContext, input: ProviderRequest) {
  await direct(ctx, input);
  const state = await settings(ctx);
  if (!state.value?.selected) missing();
  const key = { scope: "chat", id: input.chatId, key: "room" } as const;
  const binding = await ctx.values.get(key);
  const room = binding?.value;
  const model =
    input.model ??
    (record(room) && typeof room.dot === "string"
      ? room.dot
      : state.value.selected);
  const address = target(state.value, model);
  if (binding) {
    if (
      !record(room) ||
      room.owner !== address.owner ||
      room.dot !== model ||
      room.room !== address.room
    )
      throw new PluginError(
        "dots_room",
        "This chat is linked to a different Dot or account. Start a new chat.",
      );
  } else {
    await ctx.values.set({ ...key, value: address, expectedRevision: 0 });
  }
  const requestId = input.turnId;
  // The current user text is the sole message payload. Remote rooms already
  // have history. Never upload an Inf transcript, fork or hidden instructions.
  await ctx.turn.report({ model, canSteer: false });
  const sent = await request(ctx, state, {
    op: "send",
    ...address,
    text: input.text,
    request: requestId,
  });
  if (!record(sent) || sent.request !== requestId || !identifier(sent.id))
    invalid();
  const activity = {
    id: "dots.delivery",
    kind: "message",
    status: "completed",
    title: "Delivered to your Dot",
  };
  await ctx.turn.report({ activity });
  const result = await request(ctx, state, {
    op: "wait",
    ...address,
    request: requestId,
    after: sent.id,
  });
  if (!record(result) || result.request !== requestId) invalid();
  if (result.reply === null) {
    await ctx.turn.report({
      activity: {
        ...activity,
        title: "Delivered. Check Settings → Dots for later replies.",
      },
    });
  } else {
    if (
      !isEntry(result.reply) ||
      result.reply.mine ||
      result.reply.id === sent.id
    )
      invalid();
    await ctx.turn.delta({ text: result.reply.text });
  }
  return { status: "completed" } as const;
}

export default definePlugin((ctx) => {
  ctx.providers.register({
    run: (input) => run(ctx, input),
    respond() {
      throw new PluginError(
        "dots_response",
        "Dots accepts new text messages only.",
      );
    },
  });
  ctx.rpc.handle("status", async () => summary(await settings(ctx)));
  ctx.rpc.handle("catalog", async () => {
    const { value } = await settings(ctx);
    return {
      models: value?.selected
        ? value.dots
            .filter((dot) => !dot.paused)
            .map(({ id, name }) => ({
              id,
              name,
              default: id === value.selected,
            }))
        : [],
    };
  });
  ctx.rpc.handle("refresh", async (input) => {
    const state = await settings(ctx, input);
    const data = await request(ctx, state, { op: "directory" });
    if (!isDirectory(data)) invalid();
    const old = state.value;
    const previous =
      old?.owner === data.owner
        ? old.dots.find((d) => d.id === old.selected)
        : undefined;
    const current =
      previous &&
      data.dots.find(
        (d) => d.id === previous.id && d.room === previous.room && !d.paused,
      );
    const dots = data.dots.map(({ id, name, room, paused }) => ({
      id,
      name,
      room,
      paused,
    }));
    await save(ctx, state.revision, {
      dots,
      owner: data.owner,
      selected: current?.id ?? "",
      secretRevision: state.secretRevision,
    });
    return summary(await settings(ctx));
  });
  ctx.rpc.handle("configure", async (input) => {
    const state = await settings(ctx, input);
    if (input.model === "") {
      await save(ctx, state.revision, null);
    } else {
      if (!state.value) missing();
      const { dot } = target(state.value, text(input, "model"));
      await save(ctx, state.revision, { ...state.value, selected: dot });
    }
    return summary(await settings(ctx));
  });
  ctx.rpc.handle("history", async (input) => {
    const state = await settings(ctx, input);
    if (!state.value?.selected) missing();
    const address = target(state.value, text(input, "model"));
    const result = await request(ctx, state, { op: "history", ...address });
    if (
      !record(result) ||
      !Array.isArray(result.items) ||
      result.items.length > 20
    )
      invalid();
    const items = result.items.map((item) => {
      if (!isEntry(item)) invalid();
      const { id, mine, text, at } = item;
      return { id, mine, text, at };
    });
    return [...new Map(items.map((item) => [item.id, item])).values()].sort(
      (a, b) => a.at - b.at,
    );
  });
});
