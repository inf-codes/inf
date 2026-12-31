import { type Network, type Snapshot, useCore } from "@inf.codes/ui-runtime";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { Task } from "./model";

export type Source = {
  peer: string | null;
  name: string;
  state: Pick<
    Snapshot,
    "identity" | "chats" | "turns" | "cursor" | "projects" | "workspaces"
  >;
};
export type Row = Task & { owner: Source; offline: boolean; uid: string };
type Remote = Source & { tasks: Task[]; offline: boolean };
type Local = ReturnType<typeof useCore>["local"];
export const SourceContext = createContext<Source | undefined>(undefined);

export function transport(local: Local, peer: string | null) {
  return <T,>(method: string, params: Record<string, unknown>) =>
    peer === null
      ? local<T>(method, params)
      : local<T>("network.call", { peer, method, params });
}

// Freeze the owner for the lifetime of an editor. A reconnect or a changed
// filter must never redirect a write to the computer currently in focus.
export function useOwner() {
  const { state, selected, query, plugin, local } = useCore();
  const source = useContext(SourceContext);
  const peer = source?.peer;
  const request = useMemo(
    () =>
      peer === undefined || peer === selected ? query : transport(local, peer),
    [local, peer, selected, query],
  );
  return {
    state: source?.state ?? state,
    selected: source ? source.name : selected,
    query: request,
    plugin:
      request === query
        ? plugin
        : <T,>(id: string, method: string, params: Record<string, unknown>) =>
            request<T>("plugin.call", { plugin: id, method, params }),
  };
}

export function asRow(task: Task, owner: Source, offline = false): Row {
  return {
    ...task,
    owner,
    offline,
    uid: JSON.stringify([owner.state.identity.nodeId, task.id]),
  };
}

export function useSources() {
  const [refresh, reload] = useState(0);
  const { local, state, selected } = useCore();
  const [sources, set] = useState<Remote[]>([]);
  const networkId = state?.identity.networkId;
  useEffect(() => {
    if (!networkId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const cache = new Map<string | null, Remote>();
    async function read() {
      try {
        const network = await local<Network>("network.list", {});
        if (cancelled || network.networkId !== networkId) return;
        const peers: (string | null)[] = network.peers
          .filter((p) => p.role === "node")
          .map((p) => p.deviceId);
        if (!network.mobile) peers.unshift(null);
        const others = peers.filter((p) => p !== selected);
        for (const peer of cache.keys())
          if (!others.includes(peer)) cache.delete(peer);
        const update = (peer: string | null, entry?: Remote) => {
          if (cancelled) return;
          if (entry) cache.set(peer, entry);
          else cache.delete(peer);
          set((old) =>
            [
              ...old.filter((s) => s.peer !== peer),
              ...(entry ? [entry] : []),
            ].sort((a, b) => a.name.localeCompare(b.name)),
          );
        };
        set((old) => old.filter((s) => others.includes(s.peer)));
        await Promise.all(
          others.map(async (peer) => {
            const previous = cache.get(peer);
            const offline = () => {
              if (!cancelled)
                set((old) =>
                  old.map((s) =>
                    s.peer === peer ? { ...s, offline: true } : s,
                  ),
                );
            };
            if (
              peer !== null &&
              !network.peers.some((p) => p.deviceId === peer && p.online)
            )
              return offline();
            const request = transport(local, peer);
            try {
              const changed =
                !previous ||
                previous.offline ||
                (
                  await request<unknown[]>("events.list", {
                    after: previous.state.cursor,
                  })
                ).length > 0;
              let snapshot = previous?.state;
              if (changed) {
                const data = await request<Snapshot>("state.snapshot", {});
                if (
                  data.identity.networkId !== networkId ||
                  !data.plugins.some(
                    (p) => p.id === "inf.automation" && p.enabled !== false,
                  )
                ) {
                  update(peer);
                  return;
                }
                const { identity, chats, turns, cursor, projects, workspaces } =
                  data;
                snapshot = {
                  identity,
                  chats,
                  turns,
                  cursor,
                  projects,
                  workspaces,
                };
              }
              if (!snapshot || cancelled) return;
              const tasks = await request<Task[]>("plugin.call", {
                plugin: "inf.automation",
                method: "tasks",
                params: {},
              });
              update(peer, {
                peer,
                name: peer ?? network.deviceId,
                state: snapshot,
                tasks,
                offline: false,
              });
            } catch {
              offline();
            }
          }),
        );
      } catch {
        if (!cancelled)
          set((prev) => prev.map((s) => ({ ...s, offline: true })));
      } finally {
        if (!cancelled)
          timer = setTimeout(
            read,
            Array.from(cache.values()).some((s) =>
              s.tasks.some((t) => t.active),
            )
              ? 2500
              : 8000,
          );
      }
    }
    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [local, networkId, selected, refresh]);
  function commit(owner: Source, id: string, saved?: Task) {
    set((old) =>
      old.map((s) =>
        s.state.identity.nodeId !== owner.state.identity.nodeId
          ? s
          : {
              ...s,
              tasks: [
                ...(saved ? [saved] : []),
                ...s.tasks.filter((t) => t.id !== id),
              ],
            },
      ),
    );
    reload((i) => i + 1);
  }
  return {
    others: sources.filter(
      (s) => s.state.identity.networkId === networkId && s.peer !== selected,
    ),
    commit,
    refresh: () => reload((i) => i + 1),
  };
}
