import { type Installation, mergeCatalog } from "./catalog";

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };

export interface Snapshot {
  revision: number;
  plugins: Readonly<Record<string, Json>>;
}

export interface NetworkView {
  local: string | null;
  /** The phone's own identifier. Other phones are never listed on mobile. */
  phoneId?: string;
  /** The local server can issue an independent invitation for another phone. */
  canPairPhone?: boolean;
  /** Only the local server exposes directly connected peers. */
  devices?: Readonly<
    Record<
      string,
      {
        kind: "phone" | "server";
        connectedAt: number | null;
        managed?: boolean;
      }
    >
  >;
  nodes: Readonly<
    Record<string, { online: boolean; snapshot: Snapshot | null }>
  >;
}

export interface Action {
  plugin: string;
  action: string;
  payload?: Json;
}

export type Dispatch = (target: string, action: Action) => Promise<Json>;

interface Source {
  nodeId: string;
  online: boolean;
  revision: number;
  value: Json;
}

export interface AppState extends NetworkView {
  plugins: ReadonlyMap<string, readonly Source[]>;
  catalog: ReadonlyMap<string, Installation>;
}

// Index by plugin once per update. A revision only orders snapshots on its own host.
export function mergeState(
  view: NetworkView,
  official: readonly Installation[] = [],
): AppState {
  return index(view, installations(view, official));
}

function index(view: NetworkView, catalog: AppState["catalog"]): AppState {
  const plugins = new Map<string, Source[]>();
  for (const [nodeId, { online, snapshot }] of Object.entries(view.nodes)) {
    if (!snapshot) continue;
    for (const [name, value] of Object.entries(snapshot.plugins)) {
      const sources = plugins.get(name) ?? [];
      sources.push({ nodeId, online, revision: snapshot.revision, value });
      plugins.set(name, sources);
    }
  }
  return { ...view, plugins, catalog };
}

function installations(view: NetworkView, official: readonly Installation[]) {
  const catalog = mergeCatalog(view);
  for (const builtin of official) {
    const id = builtin.manifest.id;
    const choice = catalog.get(id);
    // Peers can synchronize only a user's decision on a switchable builtin.
    const enabled =
      builtin.required ||
      (choice?.revision ? choice.status : builtin.status) === "enabled";
    catalog.set(
      id,
      choice?.digest === null
        ? {
            ...builtin,
            sources: choice.sources,
            revision: choice.revision,
            writer: choice.writer,
            status: enabled ? "enabled" : "disabled",
          }
        : builtin,
    );
  }
  return catalog;
}

// Each bridge deserializes a fresh JSON tree, even when only one turn changed.
// Reuse equal branches without mutating either input. Preserve enumeration order
// (notably the order of nodes) and stop sharing unusually deep extension data.
function share<T>(previous: T | undefined, next: T, depth = 0): T {
  if (previous === next || !next || typeof next !== "object") return next;
  // A bridge can reuse an object when publishing a later revision. Own each
  // branch the first time we see it so a future write cannot mutate our cache.
  if (
    !previous ||
    typeof previous !== "object" ||
    Array.isArray(previous) !== Array.isArray(next) ||
    depth >= 64
  )
    return structuredClone(next);

  if (Array.isArray(next) && Array.isArray(previous)) {
    let copy: unknown[] | undefined =
      previous.length === next.length ? undefined : next.slice();
    for (let i = 0; i < next.length; i++) {
      const item = share(previous[i], next[i], depth + 1);
      if (!copy && item !== previous[i]) copy = previous.slice();
      if (copy) copy[i] = item;
    }
    return (copy ?? previous) as T;
  }

  const keys = Object.keys(next) as (keyof T)[];
  const oldKeys = Object.keys(previous);
  let sameKeys = oldKeys.length === keys.length;
  for (let i = 0; sameKeys && i < keys.length; i++)
    sameKeys = oldKeys[i] === keys[i];
  let copy = sameKeys ? undefined : { ...next };
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const old =
      sameKeys || Object.hasOwn(previous, key) ? previous[key] : undefined;
    const raw = next[key];
    if (!copy && old === raw) continue;
    const value =
      raw && typeof raw === "object" ? share(old, raw, depth + 1) : raw;
    if (!copy && value !== previous[key]) copy = { ...previous };
    if (copy) copy[key] = value;
  }
  return copy ?? previous;
}

export interface StateSource {
  subscribe(listener: () => void): () => void;
  getSnapshot(): AppState;
  /** Changes on reconnect, including when both notifications share a render. */
  connection?(nodeId: string): { readonly generation: number } | undefined;
}

/** One source per bridge. A reconnect may replace even an equal or newer revision. */
export function createStateSource(official: readonly Installation[] = []) {
  let view: NetworkView = { local: null, nodes: {} };
  let state = mergeState(view, official);
  const listeners = new Set<() => void>();
  const connections = new Map<string, { readonly generation: number }>();
  let generation = 0;
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => state,
    connection: (id: string) => connections.get(id),
    publish(incoming: NetworkView) {
      const next = share(view, incoming);
      if (next === view) return;

      const ids = Object.keys(view.nodes);
      const nodes = Object.keys(next.nodes);
      const sameCatalog =
        next.local === view.local &&
        nodes.length === ids.length &&
        nodes.every((id, i) => {
          const a = view.nodes[id];
          const b = next.nodes[id];
          return (
            ids[i] === id &&
            a.online === b.online &&
            a.snapshot?.plugins.plugins === b.snapshot?.plugins.plugins
          );
        });
      // Record each edge at the bridge, before React batches notifications.
      // Changing a peer or a plugin must not retire another owner's data.
      if (!sameCatalog) {
        for (const id of ids)
          if (!Object.hasOwn(next.nodes, id)) connections.delete(id);
        for (const id of nodes)
          if (view.nodes[id]?.online !== next.nodes[id].online)
            connections.set(id, { generation: ++generation });
      }
      view = next;
      state = sameCatalog
        ? index(next, state.catalog)
        : mergeState(next, official);
      for (const listener of listeners) listener();
    },
  };
}

export interface PluginContext {
  state: AppState;
  dispatch: Dispatch;
}

export interface Sourced<T> {
  key: string;
  nodeId: string;
  online: boolean;
  item: T;
  call: (action: string, payload?: Json) => Promise<Json>;
}

/** Each row keeps its source even if the same local ID exists on other hosts. */
export function collection<T extends { id: string }>(
  { state, dispatch }: PluginContext,
  plugin: string,
  select: (data: Json) => readonly T[],
): Sourced<T>[] {
  const rows = new Map<string, Sourced<T>>();
  for (const { nodeId, online, value } of state.plugins.get(plugin) ?? []) {
    const call = (action: string, payload?: Json) =>
      dispatch(nodeId, { plugin, action, payload });

    for (const item of select(value)) {
      const key = JSON.stringify([nodeId, item.id]);
      rows.set(key, { key, nodeId, online, item, call });
    }
  }
  return [...rows.values()];
}
