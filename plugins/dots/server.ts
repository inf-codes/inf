import {
  cancelCompanion,
  definePlugin,
  type Input,
  integer,
  type PluginContext,
  PluginError,
  pollCompanion,
  type ProviderRequest,
  requestCompanion,
  startCompanion,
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
  type SignInPrompt,
  type Status,
  uuid,
} from "./protocol.ts";

const directory = { scope: "profile", key: "directory" } as const;
const configured = { scope: "profile", key: "configured" } as const;
const account = { set: "dots", key: "account" };
const gatewayToken = { set: "dots", key: "token" };
type Mode = "local" | "gateway";
type Context = PluginContext & { transport: Mode };
type Linked = Directory & {
  secretRevision: number;
  selected: string;
  transport?: Mode;
};
type Settings = {
  value: Linked | null;
  revision: number;
  token: boolean;
  secretRevision: number;
};

function invalid(): never {
  throw new PluginError(
    "dots_response",
    "Unexpected Dots response. Check recent messages before sending again.",
  );
}
function missing(): never {
  throw new PluginError(
    "dots_setup",
    "Connect your account in Settings → Dots on this computer.",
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
  return result.revision;
}

async function settings(ctx: Context, input?: Input): Promise<Settings> {
  const stored = await ctx.values.get(directory);
  const revision = stored?.revision ?? 0;
  if (input && revision !== integer(input, "expectedRevision")) stale();
  const key = await ctx.secrets.status(
    ctx.transport === "gateway" ? gatewayToken : account,
  );
  if (
    input?.secretRevision !== undefined &&
    key.revision !== integer(input, "secretRevision")
  )
    stale();
  const value = stored?.value;
  const state = {
    revision,
    token: key.configured,
    secretRevision: key.revision,
  };
  if (value == null) return { ...state, value: null };
  if (
    !record(value) ||
    (value.transport ?? "gateway") !== ctx.transport ||
    (!key.configured && (ctx.transport === "gateway" || key.revision !== 0)) ||
    value.secretRevision !== state.secretRevision ||
    typeof value.selected !== "string" ||
    !isDirectory(value)
  ) {
    await save(ctx, revision, null);
    if (input) stale();
    return { ...state, revision: revision + 1, value: null };
  }
  return { ...state, value: value as Linked };
}

function summary({ revision, token, secretRevision, value }: Settings): Status {
  return {
    revision,
    secretRevision,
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

async function request(ctx: Context, state: Settings, body: Operation) {
  // Only a never-configured local vault may use the legacy private file.
  if (
    !state.token &&
    (ctx.transport === "gateway" || state.secretRevision !== 0)
  )
    throw new PluginError(
      "dots_token",
      "Add your credentials in Settings → Dots on the host computer.",
    );
  // A chat can outlive the account or token that authorized its request.
  // Check again on both sides of the network wait, including after a disconnect.
  const check = async () => {
    const snapshot = await settings(ctx);
    if (
      snapshot.revision !== state.revision ||
      snapshot.secretRevision !== state.secretRevision ||
      snapshot.token !== state.token
    )
      stale();
  };
  await check();
  let response: { status: number; body: unknown; secretRevision?: number };
  try {
    response =
      ctx.transport === "local"
        ? await requestCompanion<typeof response>({
            input: body,
            secret: { ...account, revision: state.secretRevision },
          })
        : await ctx.http.request({ endpoint: "dots", body });
    if (ctx.transport === "local" && response.secretRevision !== undefined) {
      // The packaged handler only rotates a credential for the same owner.
      if (!state.token || response.secretRevision !== state.secretRevision + 1) stale();
      state.secretRevision = response.secretRevision;
      if (state.value) {
        state.value = { ...state.value, secretRevision: state.secretRevision };
        state.revision = await save(ctx, state.revision, state.value);
      }
    }
    if (response.status !== 200)
      throw new PluginError(
        "http_status",
        `HTTPS endpoint returned ${response.status}`,
      );
  } catch (e) {
    if (e instanceof PluginError) {
      if (e.code === "companion_missing")
        throw new PluginError(
          "dots_build",
          "Update Inf on the selected computer and try again.",
        );
      if (
        e.code === "secret_missing" ||
        e.code === "invalid_secret" ||
        (e.code === "http_status" && /\b(401|403|409|412)$/.test(e.message))
      ) {
        if (state.value) await save(ctx, state.revision, null);
        if (e.message.endsWith(" 412"))
          throw new PluginError(
            "dots_token",
            "Add your credentials in Settings → Dots on the host computer.",
          );
        throw new PluginError(
          "dots_access",
          "Access was denied or the Dot changed. Check the account and reconnect.",
        );
      }
      if (e.code === "revision_conflict" || e.code === "turn_closed") throw e;
      if (e.code === "permission_denied")
        throw new PluginError(
          "dots_endpoint",
          "Use Settings → Dots on an authorized device to access this service.",
        );
    }
    throw new PluginError(
      "dots_transport",
      body.op === "send"
        ? "Delivery is uncertain. Check recent messages before sending again."
        : body.op === "wait"
          ? "Your message was delivered. Check Settings → Dots for replies."
          : "Could not read Dots. Check the service and connection.",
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

async function run(ctx: Context, input: ProviderRequest) {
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
      (room.transport ?? "gateway") !== ctx.transport ||
      room.owner !== address.owner ||
      room.dot !== model ||
      room.room !== address.room
    )
      throw new PluginError(
        "dots_room",
        "This chat is linked to a different Dot or account. Start a new chat.",
      );
  } else {
    await ctx.values.set({
      ...key,
      value: { ...address, transport: ctx.transport },
      expectedRevision: 0,
    });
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

async function link(ctx: Context, state: Settings, data: unknown, connect: boolean) {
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
    // Only an explicit connection may pick a default. A directory refresh
    // must never redirect an existing selection to a different room.
    selected:
      current?.id ??
      (connect && !old?.selected
        ? dots.find((dot) => !dot.paused)?.id
        : undefined) ??
      "",
    secretRevision: state.secretRevision,
    transport: ctx.transport,
  });
  return summary(await settings(ctx));
}

export function createProvider(transport: Mode) {
  return definePlugin((sdk) => register({ ...sdk, transport }));
}
function register(ctx: Context) {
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
  ctx.rpc.handle("authorize", async (input) => {
    if (ctx.transport !== "local") missing();
    const action = text(input, "action");
    if (action === "cancel" && uuid(input.id)) {
      await cancelCompanion(input.id);
      return null;
    }
    const state = await settings(ctx, input);
    if (state.value || input.secretRevision === undefined) stale();
    if ((action === "browser" || action === "device") && input.id === undefined) {
      return startCompanion<SignInPrompt>({
        input: { op: "signIn", device: action === "device" },
        secret: { ...account, revision: state.secretRevision },
      });
    }
    if (action !== "poll" || !uuid(input.id)) invalid();
    const result = await pollCompanion<{ status: number; body: unknown }>(input.id);
    if (result.pending) return { pending: true };
    const { status, secretRevision, body } = result.value;
    if (status === 403)
      throw new PluginError("dots_denied", "Use a personal ChatGPT account with access to Dots.");
    if (status === 502)
      throw new PluginError("dots_transport", "Could not load your Dots. Try again.");
    if (status !== 200 || secretRevision !== state.secretRevision + 1)
      throw new PluginError("dots_login", "ChatGPT sign-in failed or expired.");
    const latest = await settings(ctx);
    if (!latest.token || latest.secretRevision !== secretRevision || latest.revision !== state.revision) stale();
    return { connected: await link(ctx, latest, body, true) };
  });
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
    let data: unknown;
    try {
      data = await request(ctx, state, { op: "directory" });
    } catch (error) {
      // Missing first-use credentials are a setup step, not a failed sign-in.
      if (
        input.connect === true &&
        !state.token &&
        error instanceof PluginError &&
        error.code === "dots_token"
      )
        return { ...summary(await settings(ctx)), needsAccount: true };
      throw error;
    }
    return link(ctx, state, data, input.connect === true);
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
}

export default createProvider("local");
