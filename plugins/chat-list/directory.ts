import {
  type Chat,
  type Network,
  type Snapshot,
  useCore,
  useI18n,
  type Workspace,
} from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";
import { useDeviceNames } from "../../packages/ui-runtime/src/device-names";
import { chatTree, needsYou, type TreeItem, thread } from "./chat-tree";

type Peer = string | null;
type Directory = ReturnType<typeof summarize>;
export type Source = {
  peer: Peer;
  name: string;
  index: Directory;
  offline?: boolean;
};
export type ProjectOption = {
  source: Source;
  workspace: Workspace;
  name: string;
  worktree?: { name: string; project?: string };
  key: string;
  branchKey?: string;
};
export type Row = {
  source: Source;
  chat: Chat;
  project?: ProjectOption;
  turn?: ReturnType<Directory["last"]["get"]>;
};

function summarize(state: Snapshot) {
  const { identity, chats, workspaces, projects, cursor } = state;
  const files = state.plugins.find(
    (item) => item.id === "inf.files" && item.enabled !== false,
  );
  // Do not retain messages, attachments or activity payloads from other nodes.
  const last = new Map(
    state.turns.map(({ id, chatId, status, providerId, subagents }) => [
      chatId,
      {
        id,
        status,
        providerId,
        subagents: subagents?.map(({ id, name, status, task }) => ({
          id,
          name,
          status,
          task,
        })),
      },
    ]),
  );
  return {
    identity,
    chats,
    workspaces,
    projects,
    cursor,
    last,
    files: files && {
      id: files.id,
      version: files.version,
      bindingRevision: files.bindingRevision,
    },
    providers: new Map(
      state.plugins.flatMap(
        ({ id, version, bindingRevision, provider, enabled, configured }) => {
          if (!provider || provider.id !== id) return [];
          const ready = enabled !== false && configured === true;
          return [
            [
              id,
              {
                id,
                version,
                bindingRevision,
                name: provider.name,
                ready,
                configured,
              },
            ] as const,
          ];
        },
      ),
    ),
  };
}

export function useDirectory() {
  const { t: tr } = useI18n("ui");
  const names = useDeviceNames();
  const { state, selected, local, plugin, metadata, error } = useCore();
  const [others, setOthers] = useState<Source[]>([]);
  const [revision, refresh] = useState(0);
  const networkId = state?.identity.networkId;
  function request<T>(
    peer: Peer,
    method: string,
    params: Record<string, unknown> = {},
  ) {
    return peer === null
      ? local<T>(method, params)
      : local<T>("network.call", { peer, method, params });
  }
  useEffect(() => {
    if (!networkId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let previous: Source[] = [];
    async function read() {
      try {
        const network = await local<Network>("network.list", {});
        if (cancelled) return;
        const peers: Peer[] = network.peers
          .filter((item) => item.role === "node")
          .map((item) => item.deviceId);
        if (!network.mobile) peers.unshift(null);
        const entries = await Promise.all(
          peers
            .filter((peer) => peer !== selected)
            .map(async (peer): Promise<Source | undefined> => {
              try {
                const cached = previous.find((item) => item.peer === peer);
                if (
                  peer !== null &&
                  !network.peers.find((item) => item.deviceId === peer)?.online
                ) {
                  if (network.mobile)
                    return cached && { ...cached, offline: true };
                  // Core scopes cached snapshots to the current network and peer key.
                  const [entry] = await local<{ snapshot: Snapshot | null }[]>(
                    "network.sync",
                    { peer },
                  );
                  const data = entry?.snapshot;
                  if (!data || data.identity.networkId !== networkId) return;
                  return {
                    peer,
                    name: peer,
                    index: summarize(data),
                    offline: true,
                  };
                }
                if (cached && !cached.offline) {
                  const events = await request<unknown[]>(peer, "events.list", {
                    after: cached.index.cursor,
                  });
                  if (!events.length) return cached;
                }
                const result = await request<Snapshot>(peer, "state.snapshot");
                if (result.identity.networkId !== networkId) return;
                return {
                  peer,
                  name: peer ?? network.deviceId,
                  index: summarize(result),
                };
              } catch {
                return;
              }
            }),
        );
        if (cancelled) return;
        previous = entries.filter((item): item is Source => !!item);
        setOthers(previous);
      } catch {
        if (!cancelled) setOthers([]);
      } finally {
        if (!cancelled) timer = setTimeout(read, 4000);
      }
    }
    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selected, local, networkId, revision]);

  async function invoke<T>(
    peer: Peer,
    target: string,
    method: string,
    params: Record<string, unknown>,
  ) {
    if (peer === selected) return plugin<T>(target, method, params);
    const result = await request<T>(peer, "plugin.call", {
      plugin: target,
      method,
      params,
    });
    refresh((n) => n + 1);
    return result;
  }

  const rawSources: Source[] = state
    ? [
        {
          peer: selected,
          offline: !!error,
          name:
            selected ??
            (/^[a-f0-9-]{36}$/i.test(state.identity.deviceId)
              ? tr("This computer")
              : state.identity.deviceId),
          index: summarize(state),
        },
        ...others.filter(
          (entry) =>
            entry.peer !== selected &&
            entry.index.identity.networkId === networkId,
        ),
      ]
    : [];
  const sources = rawSources.map((source) => ({
    ...source,
    name: names.get(source.index.identity.deviceId) ?? source.name,
  }));
  const projects: ProjectOption[] = [];
  const rows: Row[] = [];
  for (const source of sources) {
    const { workspaces, projects: repos, chats, last, files } = source.index;
    const byId = new Map<string, ProjectOption>();
    for (const workspace of workspaces) {
      const repo = repos.find((item) => item.id === workspace.projectId);
      const dir =
        workspace.path.split(/[\\/]/).filter(Boolean).at(-1) ?? workspace.path;
      // Older nodes identify linked checkouts only by their distinct path.
      const linked =
        workspace.isWorktree ?? (!!repo && repo.path !== workspace.path);
      const name = !repo
        ? dir
        : repo.path === workspace.path
          ? repo.name
          : `${repo.name} / ${dir}`;
      const item = {
        source,
        workspace,
        name,
        worktree: linked ? { name: dir, project: repo?.name } : undefined,
        key: `${source.index.identity.nodeId}:${workspace.id}`,
        // Share the selected checkout's preload with Files (files-view/metadata.ts).
        branchKey:
          files && !source.offline
            ? metadata.key(
                source.index.identity,
                files,
                JSON.stringify(["branch", workspace.id, ""]),
              )
            : undefined,
      };
      projects.push(item);
      byId.set(workspace.id, item);
    }
    for (const chat of chats)
      rows.push({
        source,
        chat,
        project: byId.get(chat.workspaceId),
        turn: last.get(chat.id),
      });
  }
  return { sources, projects, rows, invoke };
}

export function date(chat: Chat) {
  return chat.updatedAt ?? chat.createdAt ?? 0;
}

export function period(chat: Chat) {
  const time = date(chat);
  if (!time) return "Earlier";
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  if (time >= midnight.getTime()) return "Today";
  midnight.setDate(midnight.getDate() - 1);
  if (time >= midnight.getTime()) return "Yesterday";
  midnight.setDate(midnight.getDate() - 6);
  if (time >= midnight.getTime()) return "Previous 7 days";
  midnight.setDate(midnight.getDate() - 23);
  if (time >= midnight.getTime()) return "Previous 30 days";
  return "Earlier";
}

export type Grouping = "project" | "recent" | "active";

export function groupChats(
  rows: Row[],
  grouping: Grouping,
  waitingFirst = false,
) {
  const byProject = grouping === "project";
  const groups = new Map<
    string,
    { key: string; label: string; rows: TreeItem[] }
  >();
  const ordered = [...rows]
    .reverse()
    .sort(
      (a, b) =>
        Number(!!b.chat.pinned) - Number(!!a.chat.pinned) ||
        date(b.chat) - date(a.chat),
    );
  const roots = chatTree(ordered);
  if (waitingFirst) {
    // Keep parent and child order stable within each priority.
    roots.sort(
      (a, b) =>
        Number(!!b.row.chat.pinned) - Number(!!a.row.chat.pinned) ||
        Number(needsYou(b)) - Number(needsYou(a)),
    );
  }
  for (const root of roots) {
    const { row } = root;
    const pinned = row.chat.pinned;
    const label = pinned
      ? "Pinned"
      : byProject
        ? (row.project?.name ?? "No project")
        : grouping === "recent"
          ? period(root.latest.chat)
          : row.chat.archived
            ? "Archived"
            : "Active";
    const key = byProject && !pinned ? (row.project?.key ?? "none") : label;
    const group = groups.get(key) ?? { key, label, rows: [] as TreeItem[] };
    for (const item of thread(root)) group.rows.push(item);
    groups.set(key, group);
  }
  return [...groups.values()];
}
