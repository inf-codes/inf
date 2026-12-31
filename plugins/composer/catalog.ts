import type { useCore } from "@inf.codes/ui-runtime";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  type AgentInfo,
  codex,
  type Model,
  type ModelLoader,
  usesAcp,
  type WireModel,
} from "./models";

interface Catalog {
  models: WireModel[];
  commands?: { name: string; description: string }[];
}
type Core = ReturnType<typeof useCore>;
type Metadata = Core["metadata"];

function readCatalog(
  metadata: Metadata,
  query: Core["query"],
  key: string,
  id: string,
  refresh = false,
) {
  return metadata.load(
    key,
    async () => {
      const result = await query<Catalog>("plugin.call", {
        plugin: id,
        method: id === codex ? "check" : "catalog",
        params: {},
      });
      if (!Array.isArray(result?.models)) throw Error("Invalid model catalog");
      return result;
    },
    refresh,
  );
}

// These providers take no workspace or chat arguments for metadata. Share their
// raw reply across chats, including the ACP slash menu and provider settings.
// Apply the user's default locally, without another CLI connection.
export function useModelLoader(
  { metadata, query, state, error }: Core,
  provider: string,
  fallback: string,
) {
  const node = state?.identity.nodeId ?? "";
  const scopes = JSON.stringify(
    state?.plugins.flatMap((plugin) => {
      const id = plugin.provider?.id;
      if (
        !id ||
        (id !== codex && !usesAcp(id)) ||
        plugin.enabled === false ||
        plugin.configured === false
      )
        return [];
      return [
        [
          id,
          metadata.key(
            state.identity,
            plugin,
            id === codex ? "check" : "catalog",
          ),
        ],
      ];
    }) ?? [],
  );
  const keys = useMemo(
    () => new Map<string, string>(JSON.parse(scopes)),
    [scopes],
  );
  const load = useMemo<ModelLoader>(() => {
    const normalized = new WeakMap<Catalog, Model[]>();
    function models(result: Catalog, id: string) {
      const existing = normalized.get(result);
      if (existing) return existing;
      const override =
        id === codex && result.models.some((m) => m.id === fallback);
      const rows = result.models.map((m) => ({
        ...m,
        efforts: m.supportedEfforts ?? [],
        serviceTiers: m.serviceTiers ?? [],
        default: override ? m.id === fallback : m.default,
      }));
      normalized.set(result, rows);
      return rows;
    }
    return Object.assign(
      async (target: string, id: string, refresh: boolean) => {
        if (target !== node || error) throw Error("Computer unavailable");
        const key = keys.get(id);
        if (!key) return [];
        return models(await readCatalog(metadata, query, key, id, refresh), id);
      },
      {
        peek: (target: string, id: string) => {
          const key = target === node && keys.get(id);
          const result = key ? metadata.peek<Catalog>(key) : undefined;
          return result && models(result, id);
        },
      },
    );
  }, [node, keys, metadata, query, fallback, error]);

  // Read the same normalized rows as the picker, including its preferred
  // default. A refresh keeps the current rows until its replacement arrives.
  const snapshot = () => load.peek?.(node, provider);
  const models = useSyncExternalStore(metadata.subscribe, snapshot, snapshot);

  const commands = useMemo(
    () => async () => {
      const key = keys.get(provider);
      if (!key || !usesAcp(provider) || error) return [];
      return (await readCatalog(metadata, query, key, provider)).commands ?? [];
    },
    [keys, metadata, query, provider, error],
  );
  return { load, commands, models };
}

// Claim no more than half of the host's four metadata slots. Search,
// refresh and diagnostics can still run while a slow CLI is starting.
export async function warmModels(
  load: ModelLoader,
  node: string,
  ids: readonly string[],
  signal: AbortSignal,
) {
  const queue = ids.values();
  async function next() {
    while (!signal.aborted) {
      const entry = queue.next();
      if (entry.done) return;
      try {
        await load(node, entry.value, false);
      } catch {
        // Only a visible picker should surface a failed lookup.
      }
    }
  }
  await Promise.all([next(), next()]);
}

export function useWarmModels(
  load: ModelLoader,
  nodeId: string,
  providers: AgentInfo[],
  selected: string | undefined,
  online: boolean,
) {
  // A new snapshot is published for each streaming update. Only a change
  // to the actual catalog, destination or selected agent should start work.
  const ids = providers
    .filter((provider) => provider.available && provider.enabled)
    .map((provider) => provider.id);
  const request = JSON.stringify(
    selected && ids.includes(selected)
      ? [selected, ...ids.filter((id) => id !== selected)]
      : ids,
  );
  useEffect(() => {
    if (!nodeId || !online || request === "[]") return;
    let pending: AbortController | undefined;
    function warm() {
      pending?.abort();
      if (document.hidden) return;
      const controller = new AbortController();
      pending = controller;
      // Let the first render finish and coalesce StrictMode remounts.
      queueMicrotask(() => {
        void warmModels(load, nodeId, JSON.parse(request), controller.signal);
      });
    }
    warm();
    document.addEventListener("visibilitychange", warm);
    return () => {
      pending?.abort();
      document.removeEventListener("visibilitychange", warm);
    };
  }, [nodeId, online, request, load]);
}
