import { useCore } from "@inf.codes/ui-runtime";
import { useEffect, useMemo } from "react";

type Row = {
  key: string;
  peer: string | null;
  workspaceId: string;
  update: (branch: string | null) => void;
};

// One observer for the sidebar. The session cache coalesces reads for
// visible rows of the same workspace and the Files panel.
export function useWorkspaceBranches() {
  const { local, metadata } = useCore();
  const list = useMemo(() => {
    const rows = new Map<Element, Row>();
    const visible = new Set<Row>();
    async function load(row: Row, refresh = false) {
      const { key, peer, workspaceId } = row;
      const call = {
        plugin: "inf.files",
        method: "branch",
        params: { workspaceId },
      };
      try {
        const { branch } = await metadata.load(
          key,
          () =>
            local<{ branch: string | null }>(
              peer === null ? "plugin.call" : "network.call",
              peer === null
                ? call
                : { peer, method: "plugin.call", params: call },
            ),
          refresh,
        );
        if (visible.has(row))
          row.update(typeof branch === "string" ? branch : null);
      } catch {
        // The worktree path or device name stays useful if Git is unavailable.
        if (visible.has(row)) row.update(null);
      }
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
        for (const row of visible) void load(row, true);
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
        };
      },
    };
  }, [local, metadata]);

  useEffect(() => {
    window.addEventListener("focus", list.refresh);
    return () => window.removeEventListener("focus", list.refresh);
  }, [list]);
  return list.watch;
}
