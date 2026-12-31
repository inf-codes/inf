import { useCore } from "@inf.codes/ui-runtime";
import { useEffect, useMemo } from "react";

type Row = {
  key: string;
  peer: string | null;
  workspaceId: string;
  update: (branch: string | null) => void;
};

// One observer for the sidebar. Pinned and ordinary rows share the same
// read, even when they become visible at different times during scrolling.
export function useWorktreeBranches() {
  const { local } = useCore();
  const list = useMemo(() => {
    const rows = new Map<Element, Row>();
    const visible = new Set<Row>();
    const requests = new Map<string, Promise<string | null>>();

    async function read({ peer, workspaceId }: Row) {
      const call = {
        plugin: "inf.files",
        method: "branch",
        params: { workspaceId },
      };
      try {
        const { branch } = await local<{ branch: string | null }>(
          peer === null ? "plugin.call" : "network.call",
          peer === null ? call : { peer, method: "plugin.call", params: call },
        );
        return typeof branch === "string" ? branch : null;
      } catch {
        // The path is still useful if the host is offline or lacks inf.files.
        return null;
      }
    }

    async function load(row: Row) {
      const request = requests.get(row.key) ?? read(row);
      requests.set(row.key, request);
      const name = await request;
      if (visible.has(row) && request === requests.get(row.key))
        row.update(name);
    }

    let observer: IntersectionObserver | undefined;
    function onVisibility(entries: IntersectionObserverEntry[]) {
      for (const { target, isIntersecting } of entries) {
        const row = rows.get(target);
        if (!row) continue;
        if (!isIntersecting) visible.delete(row);
        else {
          visible.add(row);
          void load(row);
        }
      }
    }

    return {
      refresh() {
        requests.clear();
        for (const row of visible) void load(row);
      },
      watch(element: Element, row: Row) {
        if (typeof IntersectionObserver === "undefined") return;
        observer ??= new IntersectionObserver(onVisibility);
        rows.set(element, row);
        observer.observe(element);
        return () => {
          observer?.unobserve(element);
          rows.delete(element);
          visible.delete(row);
          if (!rows.size) requests.clear();
        };
      },
    };
  }, [local]);

  useEffect(() => {
    window.addEventListener("focus", list.refresh);
    return () => window.removeEventListener("focus", list.refresh);
  }, [list]);
  return list.watch;
}
