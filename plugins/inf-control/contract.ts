import {
  type Chat,
  type Input,
  integer,
  type Json,
  type PluginContext,
  PluginError,
  type ToolRequest,
  type Turn,
  text,
} from "@inf.codes/plugin-sdk/server";

const commands: Record<string, string> = {
  list: "query archived project offset",
  info: "chat",
  projects: "query offset",
  providers: "query offset",
  models: "provider project query offset",
  worktrees: "project offset",
  create: "title project provider model worktree",
  rename: "chat title",
  open: "chat",
  pin: "chat",
  unpin: "chat",
  archive: "chat",
  restore: "chat",
  start: "title message project provider model worktree",
  send: "chat message",
  tasks: "offset",
  reply: "task message final",
};
export function fail(message: string, code = "invalid_params"): never {
  throw new PluginError(code, message);
}
export function command(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    fail("Expected Inf Control arguments");
  const params = raw as Input;
  const action = text(params, "action");
  if (!Object.hasOwn(commands, action)) fail("Unknown Inf Control action");
  const allow = (commands[action] ?? fail("Unknown action")).split(" ");
  for (const k of Object.keys(params)) {
    if (k === "action") continue;
    if (!allow.includes(k)) fail(`Unexpected field for ${action}: ${k}`);
    if (k === "offset") {
      integer(params, k);
      continue;
    }
    if (k === "archived" || k === "final") {
      if (typeof params[k] !== "boolean") fail(`Expected boolean ${k}`);
      continue;
    }
    const s = text(params, k);
    if (
      [...s].length >
        (k === "message" ? 4096 : k === "title" || k === "query" ? 240 : 512) ||
      /\p{Cc}|[\u202a-\u202e\u2066-\u2069]/u.test(
        k === "message" ? s.replace(/[\n\r\t]/g, "") : s,
      )
    )
      fail(`Invalid ${k}`);
  }
  if (["create", "start", "rename"].includes(action)) text(params, "title");
  if (
    ["rename", "pin", "unpin", "archive", "restore", "open", "send"].includes(
      action,
    )
  )
    text(params, "chat");
  if (["reply", "start", "send"].includes(action)) text(params, "message");
  return params as {
    action: string;
    chat?: string;
    title?: string;
    project?: string;
    provider?: string;
    model?: string;
    worktree?: string;
    message?: string;
    task?: string;
    final?: boolean;
    archived?: boolean;
    query?: string;
    offset?: number;
  };
}
export type Args = ReturnType<typeof command>;
export type Policy = {
  quota: number;
  autoArchive: number;
  revision: number;
  epoch: number;
  scope: string;
};
export type Origin = {
  chatId: string;
  turn?: Turn;
  tool?: ToolRequest;
  key: string;
};
export type State = { ctx: PluginContext; policy: Policy; session: string };
export type Call = State & { origin: Origin; args: Args };
export async function readState(ctx: PluginContext): Promise<State> {
  const session = await ctx.runtime.sessionId();
  const policy = await ctx.db.get<Policy>({ sql: "SELECT * FROM policy" });
  if (!policy) fail("Inf Control policy missing");
  return { ctx, policy, session };
}
export async function random(ctx: PluginContext) {
  const r = await ctx.db.get<{ id: string }>({
    sql: "SELECT lower(hex(randomblob(16))) AS id",
  });
  if (!r) fail("Could not allocate an ID");
  return r.id;
}
export function page<T>(kind: string, rows: T[], offset = 0, size = 16) {
  return {
    kind,
    items: rows.slice(offset, offset + size),
    total: rows.length,
    nextOffset: offset + size < rows.length ? offset + size : null,
  };
}
export function ref(s: State, kind: string, id: string) {
  return `${kind}/${s.policy.scope}/${id}`;
}
export function lookup<T extends { id: string }>(
  s: Call,
  kind: string,
  entries: T[],
  name: string,
  display: (item: T) => string,
): T {
  const direct = entries.find(
    (x) => ref(s, kind, x.id) === name || (!s.origin.tool && x.id === name),
  );
  if (direct) return direct;
  const matches = entries.filter((x) => display(x) === name);
  if (matches.length > 1)
    fail(
      "Ambiguous name. Ask which one, then use an exact ID.",
      "ambiguous_target",
    );
  return (
    matches[0] ?? fail("Target unavailable. Check the list again.", "not_found")
  );
}
export async function preferred(ctx: PluginContext, chatId: string) {
  return ctx.rpc.call<{ providerId: string; model?: string; revision: number }>(
    {
      plugin: "inf.conversation",
      method: "getProvider",
      params: { chatId },
    },
  );
}
export const freehand = "inf.provider-freehand";

function recipient(value?: Json) {
  // Older chats, and chats using the CLI default, store just the provider ID.
  if (value === freehand) return { providerId: freehand };
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    value.providerId === freehand &&
    typeof value.model === "string"
  )
    return { providerId: freehand, model: value.model };
}

export async function providers(ctx: PluginContext) {
  return (await ctx.providers.list())
    .filter((p) => p.enabled && p.configured)
    .map(({ id, name }) => ({ id, name }));
}
export async function resolveAgent(s: Call, chat: Chat, creating = false) {
  const chosen = creating ? s.args.provider : undefined;
  const last = await s.ctx.turns.last({ chatId: chat.id });
  const preference = await preferred(s.ctx, chat.id);
  // An empty chat created for Freehand has a routing hint in Inf Control
  // only. A real turn or an explicit chat preference takes precedence.
  const stored =
    !last && !preference.revision && !creating
      ? await s.ctx.values.get({ scope: "chat", id: chat.id, key: "recipient" })
      : null;
  const hint = recipient(stored?.value);
  const original =
    creating && s.origin.tool
      ? s.origin.tool.providerId
      : preference.revision
        ? preference.providerId
        : (last?.providerId ?? hint?.providerId ?? preference.providerId);
  const id = chosen && chosen !== "current" ? chosen : original;
  const providerId = (await providers(s.ctx)).find(
    (p) => p.id === id || p.id === `inf.provider-${id}`,
  )?.id;
  if (!providerId)
    fail(
      "Choose an enabled and configured provider for this chat.",
      "provider_unavailable",
    );
  const model =
    (last?.providerId === providerId ? last.model : undefined) ??
    (hint?.providerId === providerId ? hint.model : undefined) ??
    (preference.providerId === providerId ? preference.model : undefined);
  return { providerId, model, previousTurn: last?.id ?? null };
}
const catalogMethods = new Map([
  ["inf.provider-codex", "check"],
  ["inf.provider-acp", "catalog"],
  ["inf.provider-antigravity", "catalog"],
  [freehand, "catalog"],
]);

export async function models(s: State & { origin?: Origin }, provider: string) {
  if (s.origin?.tool?.providerId === provider)
    return s.origin.tool.models ?? [];
  const method = catalogMethods.get(provider);
  if (!method) return [];
  const result = await s.ctx.rpc.call<{
    models: { id: string; name: string }[];
  }>({
    plugin: provider,
    method,
    params: {},
  });
  return result.models.map(({ id, name }) => ({ id, name }));
}
