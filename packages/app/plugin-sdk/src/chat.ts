import type { ReactNode } from "react";
import { isObject } from "./catalog";
import type { Action, AppState, Dispatch, Json } from "./state";

// In-process contract. A provider adapter normalizes its wire format once,
// independently of how the chat history or the input is presented.
export type SessionOptions = Record<string, string | boolean>;
export interface SessionOption {
  id: string;
  name: string;
  currentValue: string | boolean;
  options?: { value: string; name: string }[];
}

export const permissionModes = ["accept-edits", "auto", "full"] as const;
export type PermissionMode = (typeof permissionModes)[number];

export type Choice = {
  provider: string;
  model?: string;
  /** Local display label. Never sent to a provider. */
  modelName?: string;
  effort?: string;
  serviceTier?: string;
  promptMode?: "plan";
  sessionOptions?: SessionOptions;
};

export interface Model {
  id: string;
  name: string;
  default: boolean;
  efforts: string[];
  serviceTiers: string[];
  sessionOptions: SessionOption[];
}

export const statuses = [
  "queued",
  "running",
  "waiting",
  "cancelling",
  "cancelled",
  "completed",
  "failed",
  "interrupted",
] as const;

export interface Question {
  id: string;
  /** Present only for an interaction owned by a built-in tool. */
  plugin?: { id: string; expiresAt: number };
  questions: {
    id: string;
    prompt: string;
    shortLabel?: string;
    allowFreeText: boolean;
    multiSelect: boolean;
    required: boolean;
    options: {
      label: string;
      value: string;
      description?: string;
      preview?: string;
    }[];
  }[];
}

export const subagentStates = [
  "running",
  "waiting",
  "completed",
  "cancelled",
  "failed",
  "interrupted",
] as const;
export const subagentStepKinds = [
  "command",
  "read",
  "search",
  "edit",
  "web",
  "tool",
  "plan",
  "progress",
] as const;

export type SubagentStep = {
  id: number;
  kind: (typeof subagentStepKinds)[number];
  status: (typeof subagentStates)[number];
  label?: string;
};

export type Subagent = {
  id: string;
  status: (typeof subagentStates)[number];
  position?: TurnPosition;
  name?: string;
  task?: string;
  result?: string;
  step?: SubagentStep;
};

export type SubagentEntry = {
  at?: number;
  status: Subagent["status"];
  step?: SubagentStep;
  /** Bounded presentation excerpts from the journal, never live child summaries. */
  blocks?: {
    kind: "diff" | "code";
    text: string;
    path?: string;
    language?: string;
  }[];
};

export type SubagentLog = {
  agent: Subagent;
  entries: SubagentEntry[];
  truncated: boolean;
};

/** Absolute UTF-16 offset in the answer and arrival order at that offset. */
export type TurnPosition = { offset: number; order: number };

export type RunningCommand = {
  id: string;
  text: string;
  startedAt: number;
  position: TurnPosition;
  output?: string;
};

export function readTurnPosition(
  value: Json | undefined,
): TurnPosition | undefined {
  if (!isObject(value)) return;
  const { offset, order } = value;
  if (
    typeof offset === "number" &&
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    typeof order === "number" &&
    Number.isSafeInteger(order) &&
    order >= 0
  )
    return { offset, order };
}

export interface Turn {
  id: string;
  choice: Choice;
  /** Format recorded by the chat owner. Older turns have no format. */
  responseFormat?: "standard" | "codex";
  /** Last provider actually started on the chat owner, independent of the queue. */
  lastRunProvider?: string;
  status: (typeof statuses)[number];
  /** Position in the queue on the computer that owns this chat. */
  queue?: { position: number } & (
    | { scope: "host" | "global"; limit: number }
    | { scope: "coordinator"; node: string }
  );
  text: string;
  /** Absolute UTF-16 offset of the first character in a trimmed live reply. */
  textStart?: number;
  thinking: string;
  permissionMode?: PermissionMode;
  tools: {
    id: string;
    name: string;
    status: string;
    position?: TurnPosition;
  }[];
  permissions: { id: string; tool: string; description: string }[];
  question?: Question;
  subagents?: Subagent[];
  runningCommands?: RunningCommand[];
  activityRevision?: number;
  activities?: Json[];
  context?: { used: number; limit?: number };
  retryOf?: string;
  forkOf?: string;
  usage?: { input: number; output: number };
  error?: string;
}

export function active(turn?: Turn) {
  return (
    turn?.status === "queued" ||
    turn?.status === "running" ||
    turn?.status === "cancelling" ||
    turn?.status === "waiting"
  );
}

export interface AgentInfo {
  id: string;
  name: string;
  /** Current display capability, independent of the configured provider ID. */
  responseFormat?: Turn["responseFormat"];
  available: boolean;
  enabled: boolean;
  icon?: ReactNode;
  plan?: boolean;
  sessionOptions?: boolean;
  acceptEdits?: boolean;
  permissionModes?: PermissionMode[];
  fork?: boolean;
  steer?: boolean;
}

export interface ModelLoader {
  (nodeId: string, id: string, refresh: boolean): Promise<Model[]>;
  /** Last successful metadata for this exact destination, without starting I/O. */
  peek?: (nodeId: string, id: string) => Model[] | undefined;
}

export interface ModelSelector {
  choice: Choice | null;
  /** A separate explicit grant for one submission, never part of model preferences. */
  permissionMode?: PermissionMode;
  setPermissionMode?: (mode: PermissionMode) => void;
  providers: AgentInfo[];
  choose: (choice: Choice | null) => void;
  manage?: () => void;
  load: ModelLoader;
}

export interface TurnDetails extends Turn {
  truncated: boolean;
  steers: string[];
}

export type ChatOperation =
  "cancel" | "respond" | "answer" | "steer" | "retry" | "fork" | "image";

export interface ChatService {
  agents(state: AppState, nodeId: string): AgentInfo[];
  turn(state: AppState, nodeId: string, id?: string): Turn | undefined;
  details(
    dispatch: Dispatch,
    nodeId: string,
    id: string,
    turnId: string,
  ): Promise<TurnDetails | undefined>;
  /** Read-only child activity, also available before the parent turn settles. */
  subagentLog?(
    dispatch: Dispatch,
    nodeId: string,
    id: string,
    turnId: string,
    agentId: string,
    live: boolean,
  ): Promise<SubagentLog | undefined>;
  action(operation: ChatOperation, payload: Json): Action;
}
