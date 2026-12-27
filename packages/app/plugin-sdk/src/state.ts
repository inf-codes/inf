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
  const plugins = new Map<string, Source[]>();
  for (const [nodeId, { online, snapshot }] of Object.entries(view.nodes)) {
    if (!snapshot) continue;
    for (const [name, value] of Object.entries(snapshot.plugins)) {
      const sources = plugins.get(name) ?? [];
      sources.push({ nodeId, online, revision: snapshot.revision, value });
      plugins.set(name, sources);
    }
  }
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
  return { ...view, plugins, catalog };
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
