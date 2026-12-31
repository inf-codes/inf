import type { useCore } from "@inf.codes/ui-runtime";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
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
        (id !== codex && !usesAcp(id) && id !== "inf.dots") ||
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
        serviceTiers:
          id === codex
            ? [
                ...new Set(
                  m.serviceTiers?.map((t) => (t === "priority" ? "fast" : t)),
                ),
              ]
            : (m.serviceTiers ?? []),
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

export function useWarmModels(
  load: ModelLoader,
  nodeId: string,
  selected: string | undefined,
) {
  // Only warm the selected provider. Other discovered CLIs are loaded
  // on demand when the user opens the picker.
  useEffect(() => {
    if (!nodeId || !selected) return;
    let active = true;
    const warm = () => {
      // Let the first render finish and coalesce StrictMode remounts.
      queueMicrotask(() => {
        if (active && !document.hidden)
          void load(nodeId, selected, false).catch(() => {
            // Only a visible picker should surface a failed lookup.
          });
      });
    };
    warm();
    document.addEventListener("visibilitychange", warm);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", warm);
    };
  }, [nodeId, selected, load]);
}
