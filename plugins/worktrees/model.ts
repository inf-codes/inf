import {
  type AppState,
  type Dispatch,
  isObject,
  type Json,
  type StateSource,
} from "@inf.codes/plugin-sdk";
import { publishedScope } from "../groups";

export const plugin = "worktrees";
export type Address = {
  nodeId: string;
  scope: string;
  revision: number;
  writer: string;
};

export type Owner = { address: Address; key: string };
export function owner(
  state: AppState,
  nodeId: string,
  generation?: number,
): Owner | undefined {
  const local = state.nodes[nodeId];
  const data = local?.snapshot?.plugins;
  const scope = publishedScope(data?.settings);
  const catalog = data?.plugins;
  const entry = isObject(catalog) ? catalog[plugin] : null;
  if (
    !local?.online ||
    !scope ||
    state.catalog.get(plugin)?.status !== "enabled" ||
    !isObject(data?.node) ||
    data.node.id !== nodeId ||
    !isObject(data.worktrees) ||
    data.worktrees.version !== 1 ||
    !isObject(entry) ||
    entry.status !== "enabled" ||
    entry.digest !== null ||
    typeof entry.revision !== "number" ||
    !Number.isSafeInteger(entry.revision) ||
    entry.revision < 0 ||
    typeof entry.writer !== "string"
  )
    return;
  const address = {
    nodeId,
    scope,
    revision: entry.revision,
    writer: entry.writer,
  };
  return {
    address,
    key: JSON.stringify([address, state.local, state.phoneId, generation]),
  };
}

export type Method = "status" | "list" | "preview" | "confirm" | "result";

export function channel(
  source: StateSource,
  dispatch: Dispatch,
  target: Owner,
) {
  const { address, key } = target;
  const { nodeId, scope, revision, writer } = address;
  const live = () =>
    owner(source.getSnapshot(), nodeId, source.connection?.(nodeId)?.generation)
      ?.key === key;
  return {
    key,
    address,
    live,
    async request(action: Method, fields: Record<string, Json>) {
      if (!live()) throw Error("changed");
      const data = await dispatch(nodeId, {
        plugin,
        action,
        payload: { ...fields, address },
      });
      if (
        !live() ||
        !isObject(data) ||
        !isObject(data.address) ||
        data.address.nodeId !== nodeId ||
        data.address.scope !== scope ||
        data.address.revision !== revision ||
        data.address.writer !== writer
      )
        throw Error("changed");
      return data;
    },
  };
}

export type Channel = ReturnType<typeof channel>;

function label(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    !/\p{Cc}/u.test(value)
  );
}
function path(value: unknown): value is string {
  return label(value) && /^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/])/i.test(value);
}
function commit(value: unknown): value is string {
  return label(value) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}

export type Badge =
  | { missing: true }
  | { name: string; branch: string }
  | { name: string; head: string };
export function badge(value: Json | undefined): Badge | undefined {
  if (!isObject(value)) return;
  if (value.missing === true) return { missing: true };
  if (!label(value.name)) return;
  if (label(value.branch) && value.head === undefined)
    return { name: value.name, branch: value.branch };
  if (commit(value.head) && value.branch === undefined)
    return { name: value.name, head: value.head };
}

export type Tree = {
  id: string;
  path: string;
  branch: string;
  base: string;
  current: boolean;
};

export function list(data: Json, projectId: string) {
  if (
    !isObject(data) ||
    data.projectId !== projectId ||
    !label(data.project) ||
    !Array.isArray(data.trees) ||
    !data.trees.length ||
    !data.trees.every(
      (row): row is Tree =>
        isObject(row) &&
        label(row.id) &&
        /^tree\/[a-f0-9]{64}$/.test(row.id) &&
        path(row.path) &&
        label(row.branch) &&
        commit(row.base) &&
        typeof row.current === "boolean",
    )
  )
    throw Error("unavailable");
  if (new Set(data.trees.map((tree) => tree.id)).size !== data.trees.length)
    throw Error("unavailable");
  const current = data.trees.filter((tree) => tree.current);
  if (current.length !== 1) throw Error("unavailable");
  return { project: data.project, trees: data.trees, source: current[0] };
}

export type Choice = { projectId: string; title: string; choice: string };
export function preview(
  data: Json,
  request: Choice,
  catalog: ReturnType<typeof list>,
) {
  if (
    !isObject(data) ||
    data.projectId !== request.projectId ||
    data.project !== catalog.project ||
    data.title !== request.title ||
    data.choice !== request.choice ||
    !label(data.chatId) ||
    !label(data.proof) ||
    !/^[a-f0-9]{48}$/.test(data.proof) ||
    typeof data.expiresAt !== "number" ||
    !Number.isSafeInteger(data.expiresAt) ||
    data.expiresAt <= 0 ||
    !isObject(data.tree) ||
    !path(data.tree.source) ||
    !path(data.tree.path) ||
    !label(data.tree.branch) ||
    !commit(data.tree.base) ||
    typeof data.tree.create !== "boolean"
  )
    throw Error("changed");
  const { source, path: folder, branch, base, create } = data.tree;
  const selected = catalog.trees.find((tree) => tree.id === request.choice);
  if (
    source !== catalog.source.path ||
    (create
      ? !request.choice.startsWith("new:") ||
        !validSlug(request.choice.slice(4)) ||
        branch !== `inf/${request.choice.slice(4)}` ||
        base !== catalog.source.base ||
        folder !== `${source}-inf-${request.choice.slice(4)}`
      : !selected ||
        selected.path !== folder ||
        selected.branch !== branch ||
        selected.base !== base)
  )
    throw Error("changed");
  return {
    ...request,
    source,
    folder,
    branch,
    base,
    create,
    project: data.project,
    chatId: data.chatId,
    proof: data.proof,
    expiresAt: data.expiresAt,
  };
}

export type Review = ReturnType<typeof preview>;
export const validSlug = (value: string) =>
  /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(value);
