import {
  type Dispatch,
  type PluginContext,
  useChatService,
} from "@inf.codes/plugin-sdk";
import {
  type SetStateAction,
  type Dispatch as Update,
  useEffect,
  useState,
} from "react";
import { chats } from "../chats/model";
import { projects } from "../projects/model";
import { invoke, revision, type Task, tasks } from "./model";

type Source = {
  rows: Task[];
  version?: number;
  error?: "offline" | "unavailable";
};
type Sources = Map<string, Source>;

function Load({
  nodeId,
  dispatch,
  version,
  online,
  refresh,
  set,
}: {
  nodeId: string;
  dispatch: Dispatch;
  version?: number;
  online: boolean;
  refresh: number;
  set: Update<SetStateAction<Sources>>;
}) {
  useEffect(() => {
    let current = true;
    function receive(result: Partial<Source>) {
      if (!current) return;
      set((previous) =>
        new Map(previous).set(nodeId, {
          rows: previous.get(nodeId)?.rows ?? [],
          ...result,
        }),
      );
    }
    if (!online || version === undefined) {
      receive({ error: online ? "unavailable" : "offline" });
      return;
    }
    receive({});
    void invoke(dispatch, nodeId, "list")
      .then((value) => receive({ rows: tasks(value), version }))
      .catch(() => receive({ error: "unavailable" }));
    return () => {
      current = false;
    };
  }, [nodeId, dispatch, version, online, refresh, set]);
  return null;
}

function status(task: Task, queued: boolean) {
  if (task.active)
    return task.paused ? "cancelling" : queued ? "queued" : "running";
  if (task.paused) return "paused";
  if (task.nextAt) return "scheduled";
  return task.recent[0]?.status ?? "completed";
}

export type Row = {
  key: string;
  nodeId: string;
  task: Task;
  status: ReturnType<typeof status>;
  project?: string;
  source?: string;
  stale: boolean;
};

export function useTasks(context: PluginContext) {
  const { state, dispatch } = context;
  const service = useChatService();
  const [results, set] = useState<Sources>(new Map());
  useEffect(() => {
    // Keep an offline owner's rows only while it belongs to this view.
    if ([...results.keys()].some((id) => !Object.hasOwn(state.nodes, id))) {
      set(
        (rows) =>
          new Map([...rows].filter(([id]) => Object.hasOwn(state.nodes, id))),
      );
    }
  }, [state.nodes, results]);
  const [refresh, reload] = useState(0);
  const nodes = Object.keys(state.nodes).sort();
  const sourceChats = chats(context);
  const sourceProjects = projects(context);
  const ready: string[] = [];
  const problems: { nodeId: string; error: "offline" | "unavailable" }[] = [];
  const rows: Row[] = [];
  let loading = false;
  const subscriptions = nodes.map((nodeId) => {
    const { online } = state.nodes[nodeId];
    const version = revision(state, nodeId);
    const data = results.get(nodeId);
    const error = !online
      ? "offline"
      : version === undefined
        ? "unavailable"
        : data?.error;
    const stale = !!error || !data || data.version !== version;
    if (error) problems.push({ nodeId, error });
    else if (stale) loading = true;
    else if (data.rows.length < 24) ready.push(nodeId);
    for (const task of data?.rows ?? []) {
      const queued =
        !!task.active &&
        service?.turn(state, nodeId, task.active.chatId)?.status === "queued";
      rows.push({
        key: JSON.stringify([nodeId, task.id]),
        nodeId,
        task,
        stale,
        status: status(task, queued),
        project: sourceProjects.find(
          (p) => p.nodeId === nodeId && p.item.id === task.projectId,
        )?.item.name,
        source: sourceChats.find(
          (c) => c.nodeId === nodeId && c.item.id === task.source,
        )?.item.title,
      });
    }
    return (
      <Load
        key={nodeId}
        nodeId={nodeId}
        dispatch={dispatch}
        online={online}
        version={version}
        refresh={refresh}
        set={set}
      />
    );
  });
  rows.sort(
    (a, b) =>
      Number(!!b.task.active) - Number(!!a.task.active) ||
      Number(a.task.paused) - Number(b.task.paused) ||
      (a.task.nextAt ?? Number.MAX_SAFE_INTEGER) -
        (b.task.nextAt ?? Number.MAX_SAFE_INTEGER),
  );
  return {
    nodes,
    ready,
    rows,
    problems,
    loading,
    subscriptions,
    refresh: () => reload((n) => n + 1),
  };
}
