import type { Model, ModelLoader } from "@inf.codes/plugin-sdk/chat";
import { useEffect, useMemo, useRef, useState } from "react";

interface Entry {
  models?: Model[];
  error?: "modelsBusy" | "modelsFailed";
}

// Capture cached models during render. The first frame should already include
// the list and its controls even if a refresh takes several seconds.
export function useCatalog(nodeId: string, load: ModelLoader, ids: string[]) {
  const request = JSON.stringify(ids);
  const [version, reload] = useState(0);
  const handled = useRef(0);
  const scope = useMemo(() => {
    const requested: string[] = JSON.parse(request);
    const cached = new Map<string, Entry>();
    for (const id of requested) {
      const models = load.peek?.(nodeId, id);
      if (models) cached.set(id, { models });
    }
    return { requested, cached };
  }, [nodeId, load, request]);
  const [result, setResult] = useState<{
    scope: typeof scope;
    entries: Map<string, Entry>;
    pending: number;
    version: number;
  }>();
  const current = result?.scope === scope ? result : undefined;
  const entries = current?.entries ?? scope.cached;
  const refreshing = !!current && version !== current.version;

  useEffect(() => {
    let live = true;
    const refresh = version !== handled.current;
    let pending = scope.requested.length;
    function publish(id: string, entry: Entry) {
      if (!live) return;
      const remaining = --pending;
      setResult((previous) => {
        const last =
          previous?.scope === scope ? previous.entries : scope.cached;
        const models = entry.models ?? last.get(id)?.models;
        return {
          scope,
          entries: new Map(last).set(id, { ...entry, models }),
          pending: remaining,
          version,
        };
      });
    }
    queueMicrotask(() => {
      if (!live) return;
      handled.current = version;
      for (const id of scope.requested) {
        void load(nodeId, id, refresh).then(
          (models) => publish(id, { models }),
          (reason) =>
            publish(id, {
              models: load.peek?.(nodeId, id),
              error: reason === "busy" ? "modelsBusy" : "modelsFailed",
            }),
        );
      }
    });
    return () => {
      live = false;
    };
  }, [nodeId, load, scope, version]);

  return {
    entries,
    loading:
      refreshing || (current ? current.pending > 0 : entries.size < ids.length),
    refresh: () => reload((v) => v + 1),
  };
}
