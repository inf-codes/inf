import { type AppState, isObject, type Json } from "@inf.codes/plugin-sdk";
import { publishedScope } from "../groups";

export const plugin = "inf-control";
const numericLimits = [0, 4, 8, 16] as const;
const allLimits = [...numericLimits, "unlimited"] as const;
type Limit = (typeof allLimits)[number];

export function limits(supportsUnlimited: boolean): readonly Limit[] {
  return supportsUnlimited ? allLimits : numericLimits;
}

function isLimit(value: unknown, supportsUnlimited: boolean): value is Limit {
  return limits(supportsUnlimited).some((item) => item === value);
}

export const changes = [
  "create",
  "start",
  "send",
  "reply",
  "rename",
  "pin",
  "unpin",
  "archive",
  "restore",
] as const;
export const statuses = [
  "pending",
  "admitted",
  "completed",
  "cancelled",
  "failed",
  "stopped",
  "interrupted",
] as const;

type ObjectValue = { [name: string]: Json };
export type Target = { id: string; title: string };
export type Address = { nodeId: string; scope: string; chatId: string };
export type Owner = {
  key: string;
  installation: [number, string];
  nodeId: string;
  scope: string;
  online: boolean;
  revision: number;
  epoch: number;
  limit: Limit;
  supportsUnlimited: boolean;
  supportsGraph: boolean;
  autoArchive?: boolean;
};

function number(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function string(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
function digest(value: unknown): value is string {
  return string(value) && /^[a-f0-9]{64}$/.test(value);
}
function taskId(value: unknown): value is string {
  return string(value) && /^[a-f0-9]{32}$/.test(value);
}
function target(data: Json): data is Target {
  return isObject(data) && string(data.id) && string(data.title);
}
function oneOf<T extends string>(
  choices: readonly T[],
  value: unknown,
): value is T {
  return choices.some((item) => item === value);
}

// An old node without its own group identity cannot authorize a change.
// Include the connection generation even when a reconnect reuses every ID.
export function owner(
  state: AppState,
  nodeId: string,
  generation?: number,
): Owner | undefined {
  const local = state.nodes[nodeId];
  const data = local?.snapshot?.plugins;
  const scope = publishedScope(data?.settings);
  const settings = data?.[plugin];
  const catalog = data?.plugins;
  const entry = isObject(catalog) ? catalog[plugin] : undefined;
  if (
    state.catalog.get(plugin)?.status !== "enabled" ||
    !scope ||
    !isObject(data?.node) ||
    data.node.id !== nodeId ||
    !isObject(entry) ||
    entry.status !== "enabled" ||
    entry.digest !== null ||
    !number(entry.revision) ||
    typeof entry.writer !== "string" ||
    !isObject(settings) ||
    !number(settings.epoch) ||
    !number(settings.revision) ||
    !(
      settings.supportsUnlimited === undefined ||
      typeof settings.supportsUnlimited === "boolean"
    ) ||
    !isLimit(settings.limit, settings.supportsUnlimited === true)
  )
    return;
  // Built-in methods come from this owner's binary. The merged catalog may
  // advertise a newer method on another computer in the same group.
  const manifest = entry.manifest;
  const supportsGraph =
    isObject(manifest) &&
    manifest.id === plugin &&
    manifest.api === 1 &&
    Array.isArray(manifest.methods) &&
    manifest.methods.includes("graph");
  return {
    nodeId,
    scope,
    installation: [entry.revision, entry.writer],
    online: local.online,
    epoch: settings.epoch,
    revision: settings.revision,
    limit: settings.limit,
    supportsUnlimited: settings.supportsUnlimited === true,
    supportsGraph,
    // Older owners support the limit, but cannot apply archive preferences.
    autoArchive:
      typeof settings.autoArchive === "boolean"
        ? settings.autoArchive
        : undefined,
    key: JSON.stringify([
      scope,
      nodeId,
      state.local,
      state.phoneId,
      generation,
      entry.revision,
      entry.writer,
      settings.epoch,
      settings.limit,
      settings.supportsUnlimited === true,
      supportsGraph,
    ]),
  };
}

export function header(
  state: AppState,
  nodeId: string,
  id: string,
): Target | undefined {
  const chats = state.nodes[nodeId]?.snapshot?.plugins.chats;
  if (!Array.isArray(chats)) return;
  return chats.find((row): row is Target => target(row) && row.id === id);
}

export type Proposal = {
  action: (typeof changes)[number];
  id: string;
  title: string;
  newTitle: string | null;
  agent: { provider: string; model?: string } | null;
  project: { id: string; name: string } | null;
  message: string | null;
  worktree: {
    create: boolean;
    source: string;
    path: string;
    branch: string;
    base: string;
  } | null;
  proof: string | null;
  expiresAt: number;
  uncertain: boolean;
  declined: boolean;
};

function proposal(data: Json): data is Proposal {
  if (
    !isObject(data) ||
    !string(data.id) ||
    !string(data.title) ||
    !oneOf(changes, data.action) ||
    !(data.proof === null || digest(data.proof)) ||
    !number(data.expiresAt) ||
    !data.expiresAt ||
    typeof data.uncertain !== "boolean" ||
    typeof data.declined !== "boolean" ||
    ((data.uncertain || data.declined) && data.proof !== null)
  )
    return false;
  const { agent, project, worktree, action, message, newTitle } = data;
  const creating = action === "create" || action === "start";
  const sending = action === "send" || action === "start" || action === "reply";
  if (
    agent !== null &&
    (!isObject(agent) ||
      !string(agent.provider) ||
      !(agent.model === undefined || string(agent.model)))
  )
    return false;
  if (
    project !== null &&
    (!isObject(project) || !string(project.id) || !string(project.name))
  )
    return false;
  if (
    (action === "rename" ? !string(newTitle) : newTitle !== null) ||
    (sending ? !string(message) : message !== null)
  )
    return false;
  if ((sending || creating) && !agent) return false;
  return (
    worktree === null ||
    (creating &&
      !!project &&
      isObject(worktree) &&
      typeof worktree.create === "boolean" &&
      string(worktree.source) &&
      string(worktree.path) &&
      string(worktree.branch) &&
      string(worktree.base) &&
      /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(worktree.base))
  );
}

function matching(data: Json, address: Address): data is ObjectValue {
  return (
    isObject(data) &&
    data.nodeId === address.nodeId &&
    data.scope === address.scope &&
    data.chatId === address.chatId
  );
}

function lookup(result: Json, nodeId: string) {
  if (result == null) return;
  if (
    !isObject(result) ||
    result.nodeId !== nodeId ||
    !Array.isArray(result.items) ||
    result.items.length > 16
  )
    throw Error("invalid_lookup");
  return result.items.map((row) => {
    if (!isObject(row)) throw Error("invalid_lookup");
    const title = [row.title, row.name, row.project, row.provider, row.model]
      .filter(string)
      .join(" · ");
    if (result.kind === "tasks") {
      // Several deliveries can belong to a single task. Only the task ID
      // is a usable address for a follow-up.
      if (
        !taskId(row.taskId) ||
        !digest(row.messageId) ||
        !oneOf(statuses, row.status)
      )
        throw Error("invalid_lookup");
      return { title, key: row.messageId, id: row.taskId, status: row.status };
    }
    if (!string(row.id)) throw Error("invalid_lookup");
    return { title, key: row.id, id: row.id };
  });
}

export function review(data: Json, address: Address, turnId: string) {
  if (
    !matching(data, address) ||
    data.turnId !== turnId ||
    !Array.isArray(data.links) ||
    data.links.length > 20 ||
    !data.links.every(target) ||
    !Array.isArray(data.proposals) ||
    data.proposals.length > 4 ||
    !data.proposals.every(proposal)
  )
    throw Error("invalid_review");
  return {
    proposals: data.proposals,
    links: data.links,
    problem:
      data.problem === "ambiguous" || data.problem === "incomplete"
        ? data.problem
        : data.problem
          ? "stale"
          : undefined,
    result: lookup(data.result, address.nodeId),
  };
}

export type Delivery = {
  messageId: string;
  taskId: string;
  targetId: string;
  title: string;
  status: (typeof statuses)[number];
  text: string;
  provider: string;
  model: string | null;
  used: number;
  limit: Limit;
  expiresAt?: number;
  incoming: boolean;
  stopped: boolean;
};

function delivery(data: Json): data is Delivery {
  return (
    isObject(data) &&
    digest(data.messageId) &&
    taskId(data.taskId) &&
    string(data.targetId) &&
    string(data.title) &&
    oneOf(statuses, data.status) &&
    string(data.text) &&
    string(data.provider) &&
    (data.model === null || string(data.model)) &&
    number(data.used) &&
    isLimit(data.limit, true) &&
    data.used > 0 &&
    (data.limit === "unlimited" || data.used <= data.limit) &&
    (data.expiresAt === undefined
      ? data.limit !== "unlimited"
      : number(data.expiresAt) &&
        data.expiresAt > 0 &&
        Number.isFinite(new Date(data.expiresAt).getTime())) &&
    typeof data.incoming === "boolean" &&
    typeof data.stopped === "boolean"
  );
}

export function inbox(data: Json, address: Address) {
  if (
    !matching(data, address) ||
    data.kind !== "tasks" ||
    !number(data.activeCount) ||
    data.activeCount > 64 ||
    !Array.isArray(data.items) ||
    data.items.length > 12 ||
    !data.items.every(delivery) ||
    !(data.nextOffset === null || number(data.nextOffset))
  )
    throw Error("invalid_inbox");
  return { items: data.items, next: data.nextOffset, active: data.activeCount };
}

export function stopPreview(data: Json, address: Address, taskId: string) {
  const { items } = inbox(data, address);
  const value = isObject(data) ? data.stop : null;
  if (
    !items.length ||
    items.some((item) => item.taskId !== taskId) ||
    !isObject(value) ||
    !digest(value.proof) ||
    !Array.isArray(value.targets) ||
    !value.targets.every(target) ||
    !value.targets.some((row) => row.id === address.chatId)
  )
    throw Error("invalid_target");
  const targets = new Set(value.targets.map((row) => row.id));
  if (items.some((item) => !targets.has(item.targetId)))
    throw Error("invalid_target");
  return { proof: value.proof, targets: value.targets };
}

export function failure(error: unknown) {
  const code = error instanceof Error ? error.message : error;
  return code === "outcome_unknown" ? "unknown" : "failed";
}
