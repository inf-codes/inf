import {
  cancelCompanion,
  definePlugin,
  type Input,
  integer,
  type PluginContext,
  PluginError,
  pollCompanion,
  requestCompanion,
  startCompanion,
  text,
} from "@inf.codes/plugin-sdk/server";
import { deviceRevision, proveDevice } from "./mcp/host.ts";
import {
  type Address,
  appearance,
  audioSdp,
  callId,
  type Directory,
  identifier,
  isDirectory,
  isEntry,
  type Operation,
  record,
  type SignInPrompt,
  type Status,
  ticket,
  uuid,
} from "./protocol.ts";

const directory = { scope: "profile", key: "directory" } as const;
const voiceReceipts = { scope: "profile", key: "voice.receipts" } as const;
const account = { set: "dots", key: "account" };
const gatewayToken = { set: "dots", key: "token" };
type Mode = "local" | "gateway";
type Context = PluginContext & { transport: Mode; connector: boolean };
type Linked = Directory & {
  secretRevision: number;
  selected: string;
  transport?: Mode;
  connection?: number;
  control?: number;
  mcp?: number;
};
type Settings = {
  connector: boolean;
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
    connector: ctx.connector,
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

function summary({
  revision,
  token,
  secretRevision,
  value,
  connector,
}: Settings): Status {
  return {
    ...(connector && { connector: true }),
    ...(connector && value?.control && value.mcp && { mcp: value.mcp }),
    revision,
    secretRevision,
    token,
    loaded: !!value,
    voice: !!value && token && value.transport === "local",
    control:
      token &&
      value?.transport === "local" &&
      Number.isSafeInteger(value.control)
        ? (value.control ?? 0)
        : 0,
    connection: value?.connection ?? revision,
    selected: value?.selected ?? "",
    dots:
      value?.dots.map(({ id, name, paused, appearance: style }) => ({
        id,
        name,
        paused,
        appearance: appearance(style),
      })) ?? [],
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
    throw new PluginError("dots_token", "Connect Dots on the host computer.");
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
      if (!state.token || response.secretRevision !== state.secretRevision + 1)
        stale();
      state.secretRevision = response.secretRevision;
      if (state.value) {
        state.value = { ...state.value, secretRevision: state.secretRevision };
        state.revision = await save(ctx, state.revision, state.value);
      }
    }
    if (body.op === "voice" && response.status !== 200) {
      const code =
        response.status === 429
          ? "dots_voice_limit"
          : response.status === 409
            ? "dots_voice_busy"
            : [401, 403, 404].includes(response.status)
              ? "dots_voice_denied"
              : "dots_voice";
      throw new PluginError(code, "Could not connect the Dot call.");
    }
    if (response.status !== 200)
      throw new PluginError(
        "http_status",
        `HTTPS endpoint returned ${response.status}`,
      );
  } catch (e) {
    if (e instanceof PluginError) {
      if (e.code.startsWith("dots_voice")) throw e;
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
            "Connect Dots on the host computer.",
          );
        throw new PluginError(
          "dots_access",
          "Access was denied or the Dot changed. Check the account and reconnect.",
        );
      }
      if (e.code === "revision_conflict") throw e;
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
        : "Could not read Dots. Check the service and connection.",
    );
  }
  await check();
  return response.body;
}

async function link(
  ctx: Context,
  state: Settings,
  data: unknown,
  connect: boolean,
) {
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
  const dots = data.dots.map(
    ({ id, name, room, paused, appearance: style }) => ({
      appearance: appearance(style),
      id,
      name,
      room,
      paused,
    }),
  );
  await save(ctx, state.revision, {
    dots,
    owner: data.owner,
    connection: current
      ? (old?.connection ?? state.revision)
      : state.revision + 1,
    control: current ? old?.control : undefined,
    mcp: current ? old?.mcp : undefined,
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

export function createDots(transport: Mode) {
  return definePlugin((sdk) =>
    register({
      ...sdk,
      transport,
      connector: transport === "local",
    }),
  );
}
function register(ctx: Context) {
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
    if (
      (action === "browser" || action === "device") &&
      input.id === undefined
    ) {
      return startCompanion<SignInPrompt>({
        input: { op: "signIn", device: action === "device" },
        secret: { ...account, revision: state.secretRevision },
      });
    }
    if (action !== "poll" || !uuid(input.id)) invalid();
    const result = await pollCompanion<{ status: number; body: unknown }>(
      input.id,
    );
    if (result.pending) return { pending: true };
    const { status, secretRevision, body } = result.value;
    if (status === 403)
      throw new PluginError(
        "dots_denied",
        "Use a personal ChatGPT account with access to Dots.",
      );
    if (status === 502)
      throw new PluginError(
        "dots_transport",
        "Could not load your Dots. Try again.",
      );
    if (status !== 200 || secretRevision !== state.secretRevision + 1)
      throw new PluginError("dots_login", "ChatGPT sign-in failed or expired.");
    const latest = await settings(ctx);
    if (
      !latest.token ||
      latest.secretRevision !== secretRevision ||
      latest.revision !== state.revision
    )
      stale();
    return { connected: await link(ctx, latest, body, true) };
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
    if (input.control !== undefined) {
      if (
        typeof input.control !== "boolean" ||
        !state.token ||
        ctx.transport !== "local" ||
        !state.value?.selected ||
        state.value.selected !== input.dot
      )
        stale();
      target(state.value, state.value.selected);
      await save(ctx, state.revision, {
        ...state.value,
        connection: state.value.connection ?? state.revision,
        control: input.control ? state.revision + 1 : undefined,
        mcp: undefined,
      });
    } else if (input.dot === "") {
      await save(ctx, state.revision, null);
    } else {
      if (!state.value) missing();
      const { dot } = target(state.value, text(input, "dot"));
      if (dot !== state.value.selected)
        await save(ctx, state.revision, {
          ...state.value,
          selected: dot,
          connection: state.revision + 1,
          control: undefined,
          mcp: undefined,
        });
    }
    return summary(await settings(ctx));
  });

  if (ctx.connector)
    ctx.rpc.handle("connector", async (input) => {
      const state = await settings(ctx);
      const value = state.value;
      if (
        ctx.transport !== "local" ||
        !state.token ||
        !value?.control ||
        integer(input, "control") !== value.control ||
        value.selected !== input.dot
      )
        stale();
      const address = target(value, value.selected);
      const action = text(input, "action");
      if (action === "forget") {
        if (value.mcp && integer(input, "revision") === value.mcp) {
          await save(ctx, state.revision, { ...value, mcp: undefined });
        } else if (value.mcp) stale();
        return { ok: true };
      }
      if (action === "enroll" || action === "resume") {
        if ((action === "resume") !== !!value.mcp) stale();
        const proof = await proveDevice(
          ctx,
          input.nonce,
          JSON.stringify([
            address.owner,
            address.room,
            address.dot,
            value.control,
          ]),
          value.mcp,
        );
        const latest = await settings(ctx);
        if (
          latest.value?.control !== value.control ||
          latest.value?.mcp !== value.mcp
        )
          stale();
        return proof;
      }
      const revision = integer(input, "revision");
      await deviceRevision(ctx, revision);
      if (action === "remember") {
        if (value.mcp && value.mcp !== revision) stale();
        if (!value.mcp)
          await save(ctx, state.revision, { ...value, mcp: revision });
        return { ok: true };
      }
      if (action !== "connect" || value.mcp || !ticket(input.pairing)) stale();
      const result = await request(ctx, state, {
        op: "connector",
        ...address,
        pairing: input.pairing,
      });
      if (
        !record(result) ||
        (result.step !== "approve" && result.step !== "manual")
      )
        invalid();
      return { step: result.step };
    });
  ctx.rpc.handle("message", async (input) => {
    const state = await settings(ctx, input);
    const dot = text(input, "dot");
    if (!state.value || state.value.selected !== dot) stale();
    const message = text(input, "text").trim();
    if (!uuid(input.request) || message.length > 10000 || !message) invalid();
    if (input.control !== undefined || input.voiceKey !== undefined) {
      if (state.value.mcp) stale();
      if (
        ctx.transport !== "local" ||
        !state.token ||
        !state.value.control ||
        state.value.control !== integer(input, "control")
      )
        stale();
    }
    if (input.voiceKey !== undefined) {
      if (
        typeof input.voiceKey !== "string" ||
        !/^[a-f0-9]{64}$/.test(input.voiceKey)
      )
        invalid();
      // Reserve before POST. Competing windows and reconnects cannot both
      // claim this utterance. Do not retry an uncertain network write.
      const saved = await ctx.values.get(voiceReceipts);
      const recent = saved?.value ?? [];
      if (!Array.isArray(recent)) invalid();
      if (recent.some((item) => record(item) && item.key === input.voiceKey))
        return { duplicate: true };
      await ctx.values.set({
        ...voiceReceipts,
        expectedRevision: saved?.revision ?? 0,
        value: [
          ...recent.slice(-1023),
          { key: input.voiceKey, request: input.request },
        ],
      });
    }
    const result = await request(ctx, state, {
      op: "send",
      ...target(state.value, dot),
      request: input.request,
      text: message,
    });
    if (
      !record(result) ||
      !identifier(result.id) ||
      result.request !== input.request
    )
      invalid();
    return { id: result.id, request: input.request };
  });
  ctx.rpc.handle("voice", async (input) => {
    // Rotation may update the credential revision between offer and attach.
    // All controls remain bound to the same selection and account.
    const state = await settings(
      ctx,
      input.action === "start" ? input : undefined,
    );
    if (
      integer(input, "connection") !==
      (state.value?.connection ?? state.revision)
    )
      stale();
    const dot = text(input, "dot");
    if (!state.value || state.value.selected !== dot) stale();
    if (!state.token || ctx.transport !== "local")
      throw new PluginError(
        "dots_voice_denied",
        "Sign in with ChatGPT to call this Dot.",
      );
    const address = target(state.value, dot);
    const { action, offer, call } = input;
    if (action === "start" && audioSdp(offer) && call === undefined) {
      const result = await request(ctx, state, {
        op: "voice",
        ...address,
        action,
        offer,
      });
      if (
        !record(result) ||
        !callId(result.call) ||
        typeof result.attach !== "boolean" ||
        !audioSdp(result.answer)
      )
        invalid();
      return {
        answer: result.answer,
        call: result.call,
        attach: result.attach,
      };
    }
    if (
      (action === "attach" || action === "stop") &&
      callId(call) &&
      offer === undefined
    ) {
      const result = await request(ctx, state, {
        op: "voice",
        ...address,
        action,
        call,
      });
      if (!record(result) || result.ok !== true) invalid();
      return { ok: true };
    }
    invalid();
  });
  ctx.rpc.handle("history", async (input) => {
    const state = await settings(ctx, input);
    if (!state.value?.selected) missing();
    if (state.value.selected !== text(input, "dot")) stale();
    const address = target(state.value, state.value.selected);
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
    // Older directories predate avatars. Reuse the profile fetched for this
    // read, without changing the connection or interrupting an active call.
    const look = appearance(result.appearance);
    const current = state.value.dots.find((d) => d.id === address.dot);
    if (
      look &&
      current &&
      JSON.stringify(look) !== JSON.stringify(appearance(current.appearance))
    ) {
      await save(ctx, state.revision, {
        ...state.value,
        connection: state.value.connection ?? state.revision,
        dots: state.value.dots.map((d) =>
          d === current ? { ...d, appearance: look } : d,
        ),
      });
    }
    return [...new Map(items.map((item) => [item.id, item])).values()].sort(
      (a, b) => a.at - b.at,
    );
  });
}

export default createDots("local");
