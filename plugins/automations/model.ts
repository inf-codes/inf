import {
  type AppState,
  type Dispatch,
  isObject,
  type Json,
  navigateTo,
  type PluginContext,
} from "@inf.codes/plugin-sdk";
import type { ChatService } from "@inf.codes/plugin-sdk/chat";

export const plugin = "automations";
export const maxSteps = 8;

export type TaskContext = PluginContext & {
  service?: ChatService;
};

export function showTasks() {
  navigateTo("/automations");
}

// Changing a pairing recreates the mobile WebView. Also isolate any live
// change of local identity, even when the new view reuses remote node IDs.
export function viewer(state: AppState) {
  return JSON.stringify([state.local, state.phoneId]);
}

export function endedOnce(task: Task) {
  return (
    task.plan.schedule.kind !== "cron" && task.nextAt === null && !task.active
  );
}

export type Schedule =
  | { kind: "delay"; minutes: number }
  | { kind: "once"; at: string }
  | { kind: "cron"; expression: string };

export type Plan = {
  title: string;
  steps: string[];
  schedule: Schedule;
  timezone: string;
  target: "source" | "new";
};

export type Agent = { provider: string; model?: string | null };
export type Origin = { source: string; turnId: string; agent: Agent };
export type Proposal = Origin & { plan: Plan; confirmed: boolean };
export type Run = {
  id: string;
  chatId: string;
  step: number;
  total: number;
  timezone: string;
  status: "running" | "failed" | "cancelled" | "completed";
  error: string | null;
  startedAt: number;
};
export type Task = {
  id: string;
  version: number;
  source: string;
  projectId: string | null;
  agent: Agent;
  plan: Plan;
  paused: boolean;
  notice: string | null;
  nextAt: number | null;
  active: Run | null;
  recent: Run[];
};

export const presets = [
  ["daily", "0 9 * * *"],
  ["weekdays", "0 9 * * 1-5"],
  ["weekly", "0 9 * * 1"],
  ["hourly", "0 * * * *"],
] as const;

export function localZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function zones(current: string) {
  return Array.from(
    new Set([
      localZone(),
      "UTC",
      current,
      ...(Intl.supportedValuesOf?.("timeZone") ?? []),
    ]),
  );
}

export function dateTime(
  at: number,
  timezone: string,
  locale: string,
  compact = false,
) {
  try {
    if (compact)
      return new Intl.DateTimeFormat(locale, {
        timeZone: timezone,
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(at);
    return new Intl.DateTimeFormat(locale, {
      timeZone: timezone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(at);
  } catch {
    return new Date(at).toISOString();
  }
}

function timestamp(value: Json | undefined): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 8.64e15
  );
}

function schedule(value: Json | undefined): value is Schedule {
  if (!isObject(value)) return false;
  switch (value.kind) {
    case "delay":
      return (
        timestamp(value.minutes) && value.minutes > 0 && value.minutes <= 525600
      );
    case "once":
      return (
        typeof value.at === "string" &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value.at)
      );
    case "cron":
      return (
        typeof value.expression === "string" && value.expression.length <= 128
      );
    default:
      return false;
  }
}

function agent(value: Json | undefined): value is Agent {
  return (
    isObject(value) &&
    typeof value.provider === "string" &&
    !!value.provider &&
    (value.model == null || typeof value.model === "string")
  );
}

export function plan(value: Json | undefined): value is Plan {
  return (
    isObject(value) &&
    typeof value.title === "string" &&
    !!value.title.trim() &&
    Array.from(value.title).length <= 80 &&
    typeof value.timezone === "string" &&
    !!value.timezone &&
    (value.target === "source" || value.target === "new") &&
    schedule(value.schedule) &&
    Array.isArray(value.steps) &&
    value.steps.length > 0 &&
    value.steps.length <= maxSteps &&
    value.steps.every(
      (s) =>
        typeof s === "string" && !!s.trim() && Array.from(s).length <= 4096,
    )
  );
}

function run(value: Json): value is Run {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    typeof value.chatId === "string" &&
    timestamp(value.step) &&
    timestamp(value.startedAt) &&
    timestamp(value.total) &&
    value.total <= maxSteps &&
    value.step < value.total &&
    typeof value.timezone === "string" &&
    (value.error === null || typeof value.error === "string") &&
    ["running", "completed", "failed", "cancelled"].some(
      (s) => s === value.status,
    )
  );
}

function task(value: Json): value is Task {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    timestamp(value.version) &&
    typeof value.source === "string" &&
    (value.projectId === null || typeof value.projectId === "string") &&
    typeof value.paused === "boolean" &&
    (value.notice === null || typeof value.notice === "string") &&
    (value.nextAt === null || timestamp(value.nextAt)) &&
    plan(value.plan) &&
    agent(value.agent) &&
    (value.active === null || run(value.active)) &&
    Array.isArray(value.recent) &&
    value.recent.every(run)
  );
}

export function tasks(value: Json) {
  if (!Array.isArray(value) || !value.every(task)) throw Error("invalid list");
  return value;
}

export function readProposal(
  value: Json,
  source: string,
  turnId: string,
  body: string,
): Proposal | undefined {
  // Compare to the owner's canonical fence. Never use parsed Markdown as a
  // scheduling payload or accept any agent-supplied host, chat, or permission.
  if (
    !isObject(value) ||
    !agent(value.agent) ||
    typeof value.confirmed !== "boolean" ||
    value.body !== body.trim()
  )
    return;
  let data: Json;
  try {
    data = JSON.parse(value.body);
  } catch {
    return;
  }
  if (!plan(data)) return;
  return {
    source,
    turnId,
    confirmed: value.confirmed,
    agent: value.agent,
    plan: {
      ...data,
      timezone: data.timezone === "local" ? localZone() : data.timezone,
    },
  };
}

export function revision(state: AppState, nodeId: string) {
  const value = state.nodes[nodeId]?.snapshot?.plugins[plugin];
  return typeof value === "number" ? value : undefined;
}

export function invoke(
  dispatch: Dispatch,
  nodeId: string,
  action: string,
  payload: Json = null,
) {
  return dispatch(nodeId, { plugin, action, payload });
}

export function failure(reason: unknown) {
  switch (reason) {
    case "outcome_unknown":
      return "unknown";
    case "offline":
      return "offline";
    case "busy":
      return "changed";
    case "invalid_payload":
      return "invalid";
    default:
      return "unavailable";
  }
}

export function initialPlan(): Plan {
  return {
    title: "",
    steps: [""],
    timezone: localZone(),
    schedule: { kind: "delay", minutes: 60 },
    target: "source",
  };
}

export async function save(
  dispatch: Dispatch,
  nodeId: string,
  data: Plan,
  owner: { task: Task } | { origin: Origin; requestId?: string },
) {
  if ("task" in owner) {
    const { id, version } = owner.task;
    return invoke(
      dispatch,
      nodeId,
      endedOnce(owner.task) ? "restart" : "edit",
      { id, version, plan: data },
    );
  }
  const { source, turnId } = owner.origin;
  const receipt = await invoke(dispatch, nodeId, "create", {
    source,
    turnId,
    plan: data,
    ...(owner.requestId ? { requestId: owner.requestId } : { proposal: true }),
  });
  if (
    !isObject(receipt) ||
    typeof receipt.id !== "string" ||
    !receipt.id ||
    typeof receipt.version !== "number" ||
    !Number.isSafeInteger(receipt.version) ||
    receipt.version < 1 ||
    !(receipt.nextAt === null || timestamp(receipt.nextAt))
  ) {
    throw "outcome_unknown";
  }
  return receipt;
}
