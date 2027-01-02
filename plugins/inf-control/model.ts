import type { Chat } from "@inf.codes/ui-runtime";

export const backend = "inf.inf-control";
export const limits = [0, 4, 8, 16, "unlimited"] as const;
export type Limit = (typeof limits)[number];
export const actions = {
  create: "Create a chat",
  start: "Create a chat and send a task",
  send: "Send a task",
  reply: "Reply to agent",
  rename: "Rename chat",
  pin: "Pin chat",
  unpin: "Unpin chat",
  archive: "Archive chat",
  restore: "Restore chat",
  open: "Open chat",
};
export interface Proposal {
  id: string;
  chatId: string;
  targetChatId?: string;
  title: string;
  action: keyof typeof actions;
  message?: string;
  newTitle?: string;
  workspacePath?: string;
  branch?: string;
  proof: string;
  expiresAt?: number;
  provider?: string;
  fullAccess?: boolean;
  model?: string;
}
export interface Overview {
  limit: Limit;
  autoArchive: boolean;
  revision: number;
  proposals: Proposal[];
  deliveries: Delivery[];
  open?: { id: string; sourceChatId: string; chatId: string };
}
export type Status =
  | "pending"
  | "admitted"
  | "completed"
  | "cancelled"
  | "failed"
  | "stopped"
  | "interrupted";
export interface Delivery {
  seq: number;
  taskId: string;
  chainId: string;
  coordinator: string;
  worker: string;
  workerTitle?: string;
  workerPeer?: string;
  from: string;
  to: string;
  text: string;
  status: Status;
  assignment: boolean;
  final?: boolean;
  expiresAt?: number;
  createdAt?: number;
  stopped?: boolean;
  limit?: Limit;
  used?: number;
  provider?: string;
  model?: string;
}
export type NamedChat = {
  id: string;
  title: string;
  label: string;
  archived: boolean;
};

export function active(status: Status | null) {
  return status === "admitted" || status === "pending";
}
export function deliveryLabel(status: Status | null, coordinator = false) {
  switch (status) {
    case null:
      return coordinator ? "No replies yet" : "Earlier assignment";
    case "pending":
      return coordinator ? "Reply queued" : "Queued";
    case "admitted":
      return coordinator ? "Processing a reply" : "In progress";
    case "completed":
      return coordinator ? "Reply processed" : "Processed";
    default:
      return status[0].toUpperCase() + status.slice(1);
  }
}

// Titles are presentation only. Two chats can have exactly the same title.
export function namedChats(data: Chat[]) {
  const chats = new Map<string, NamedChat>();
  const names = new Map<string, NamedChat[]>();
  for (const { id, title, archived } of data) {
    const row = { id, title, label: title, archived: !!archived };
    chats.set(id, row);
    const group = names.get(title) ?? [];
    group.push(row);
    names.set(title, group);
  }
  for (const rows of names.values()) {
    if (rows.length < 2) continue;
    rows.sort((a, b) => a.id.localeCompare(b.id));
    rows.forEach((row, index) => {
      row.label = `${index + 1} · ${row.title}`;
    });
  }
  return chats;
}
