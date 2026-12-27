import type { ReactNode } from "react";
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

export type Choice = {
  provider: string;
  model?: string;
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
  questions: {
    id: string;
    prompt: string;
    shortLabel?: string;
    allowFreeText: boolean;
    multiSelect: boolean;
    required: boolean;
    options: { label: string; value: string; description?: string }[];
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
export type Subagent = {
  id: string;
  status: (typeof subagentStates)[number];
  name?: string;
  task?: string;
  result?: string;
};

export interface Turn {
  id: string;
  choice: Choice;
  status: (typeof statuses)[number];
  text: string;
  thinking: string;
  tools: { id: string; name: string; status: string }[];
  permissions: { id: string; tool: string; description: string }[];
  question?: Question;
  subagents?: Subagent[];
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
    turn?.status === "running" ||
    turn?.status === "cancelling" ||
    turn?.status === "waiting"
  );
}

export interface AgentInfo {
  id: string;
  name: string;
  available: boolean;
  enabled: boolean;
  icon?: ReactNode;
  plan?: boolean;
  sessionOptions?: boolean;
  acceptEdits?: boolean;
  fork?: boolean;
  steer?: boolean;
}

export interface ModelSelector {
  choice: Choice | null;
  providers: AgentInfo[];
  choose: (choice: Choice | null) => void;
  manage?: () => void;
  load: (nodeId: string, id: string, refresh: boolean) => Promise<Model[]>;
}

export interface TurnDetails extends Turn {
  truncated: boolean;
  steers: string[];
}

export type ChatOperation =
  "cancel" | "respond" | "answer" | "steer" | "retry" | "fork";

export interface ChatService {
  agents(state: AppState, nodeId: string): AgentInfo[];
  turn(state: AppState, nodeId: string, id?: string): Turn | undefined;
  details(
    dispatch: Dispatch,
    nodeId: string,
    id: string,
    turnId: string,
  ): Promise<TurnDetails | undefined>;
  action(operation: ChatOperation, payload: Json): Action;
}
