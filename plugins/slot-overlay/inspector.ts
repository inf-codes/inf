import { useSyncExternalStore } from "react";

export type Slot = { name: string; owners: readonly string[] };
export type Counts = { mounted: number; visible: number; empty: number };
type Mounts = ReadonlyMap<string, Counts>;
type Snapshot = { active: boolean; mounts: Mounts; focus?: string };

// Each view installation owns its state. A settings page can unmount while
// the overlay stays active, but inspection never carries over to another app.
export function createInspector() {
  const listeners = new Set<() => void>();
  let state: Snapshot = { active: false, mounts: new Map() };
  function publish(next: Snapshot) {
    state = next;
    for (const listener of listeners) listener();
  }
  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    enable(active: boolean) {
      if (state.active !== active) publish({ active, mounts: new Map() });
    },
    focus(name?: string) {
      if (state.active) publish({ ...state, focus: name });
    },
    update(mounts: Mounts) {
      if (!state.active) return;
      // Scrolling can move every outline without changing the catalog.
      if (
        mounts.size === state.mounts.size &&
        [...mounts].every(([name, count]) => {
          const old = state.mounts.get(name);
          return (
            old?.mounted === count.mounted &&
            old.visible === count.visible &&
            old.empty === count.empty
          );
        })
      )
        return;
      publish({ ...state, mounts });
    },
  };
}
export type Inspector = ReturnType<typeof createInspector>;

export function useInspector(inspector: Inspector) {
  return useSyncExternalStore(
    inspector.subscribe,
    inspector.snapshot,
    inspector.snapshot,
  );
}

export function shortcut(
  event: Pick<
    KeyboardEvent,
    | "code"
    | "metaKey"
    | "ctrlKey"
    | "shiftKey"
    | "altKey"
    | "repeat"
    | "isComposing"
    | "defaultPrevented"
  >,
) {
  return (
    event.code === "KeyL" &&
    event.metaKey !== event.ctrlKey &&
    event.shiftKey &&
    !event.altKey &&
    !event.repeat &&
    !event.isComposing &&
    !event.defaultPrevented
  );
}

export type Filter = "All" | "Mounted" | "Visible" | "Empty" | "Unowned";

export function catalog(
  slots: readonly Slot[],
  mounts: Mounts,
  query: string,
  filter: Filter,
) {
  const names = new Map<string, Set<string>>();
  for (const { name, owners } of slots) {
    const ids = names.get(name) ?? new Set<string>();
    for (const owner of owners) ids.add(owner);
    names.set(name, ids);
  }
  for (const name of mounts.keys()) {
    if (!names.has(name)) names.set(name, new Set());
  }
  const needle = query.trim().toLowerCase();
  return [...names]
    .flatMap(([name, ids]) => {
      const count = mounts.get(name);
      if (
        (filter === "Mounted" && !count?.mounted) ||
        (filter === "Visible" && !count?.visible) ||
        (filter === "Empty" && !count?.empty) ||
        (filter === "Unowned" && ids.size)
      )
        return [];
      const owners = [...ids].sort();
      if (
        needle &&
        ![name, ...owners].some((value) => value.toLowerCase().includes(needle))
      )
        return [];
      return [{ name, owners, count }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
