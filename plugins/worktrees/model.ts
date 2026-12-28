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

export type Owner = { address: Address; key: string; installation: string };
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
  const installation = JSON.stringify([address, state.local, state.phoneId]);
  return {
    address,
    installation,
    key: JSON.stringify([installation, generation]),
  };
}

export type Method = "status" | "list" | "preview" | "confirm" | "result";

export type Receipt = { chatId: string; receipt: string };
type Pending = Receipt & {
  address: Address;
  projectId: string;
  installation: string;
};

// Only a read capability crosses connection generations. Scope it to the
// original bridge in memory and discard it if the client or owner changes.
const receipts = new WeakMap<StateSource, Map<string, Pending>>();
function remember(source: StateSource, entry: Pending) {
  let pending = receipts.get(source);
  if (!pending) {
    pending = new Map<string, Pending>();
    receipts.set(source, pending);
    const records = pending;
    const unsubscribe = source.subscribe(() => {
      const state = source.getSnapshot();
      for (const [id, row] of records) {
        const node = state.nodes[row.address.nodeId];
        if (
          node &&
          !node.online &&
          JSON.stringify([row.address, state.local, state.phoneId]) ===
            row.installation &&
          (!node.snapshot ||
            publishedScope(node.snapshot.plugins.settings) ===
              row.address.scope)
        )
          continue;
        if (owner(state, row.address.nodeId)?.installation !== row.installation)
          records.delete(id);
      }
      if (!records.size) {
        unsubscribe();
        receipts.delete(source);
      }
    });
  }
  pending.set(entry.receipt, entry);
}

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
    pending(projectId: string): Receipt[] {
      if (!live()) return [];
      return [...(receipts.get(source)?.values() ?? [])]
        .filter(
          (entry) =>
            entry.installation === target.installation &&
            entry.projectId === projectId,
        )
        .map(({ chatId, receipt }) => ({ chatId, receipt }))
        .reverse();
    },
    remember(projectId: string, { chatId, receipt }: Receipt) {
      if (!live()) throw Error("changed");
      remember(source, {
        address,
        projectId,
        chatId,
        receipt,
        installation: target.installation,
      });
    },
    forget({ receipt }: Receipt) {
      const pending = receipts.get(source);
      if (pending?.get(receipt)?.installation === target.installation)
        pending.delete(receipt);
    },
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
    !label(data.receipt) ||
    !/^[a-f0-9]{64}$/.test(data.receipt) ||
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
    receipt: data.receipt,
    expiresAt: data.expiresAt,
  };
}

export type Review = ReturnType<typeof preview>;
export const validSlug = (value: string) =>
  /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(value);
