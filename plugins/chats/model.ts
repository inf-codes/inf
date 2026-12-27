import {
  type Action,
  collection,
  type Dispatch,
  isObject,
  type Json,
  type PluginContext,
  type Sourced,
} from "@inf.codes/plugin-sdk";
import { createContext, useContext } from "react";
import type { Selection } from "../workbench/context";

interface Chat {
  id: string;
  title: string;
  updatedAt: number;
  messageCount: number;
}

export type ChatRow = Sourced<Chat>;

export interface Draft {
  text: string;
  status: "idle" | "sending" | "failed" | "unknownSend" | "unknownCreate";
}

// Only an in-process plugin can contribute a delivery mechanism. It receives
// the text once, on submit, never on every keystroke.
export interface Delivery {
  mode: "send" | "busy" | "blocked";
  action?: (id: string, text: string) => Action;
  created?: (id: string) => void;
}

interface ComposerScope {
  nodeId: string;
  id?: string;
  online: boolean;
  locked: boolean;
  insert: (text: string) => void;
  voiceBusy: (busy: boolean) => void;
  bind: (delivery: Delivery) => () => void;
}

export const ComposerContext = createContext<ComposerScope | null>(null);

export function useChatComposer() {
  const context = useContext(ComposerContext);
  if (!context) throw Error("Missing chat editor");
  return context;
}

export function activeChat(rows: ChatRow[], selected: Selection | null) {
  return selected
    ? rows.find(
        ({ item, nodeId }) =>
          selected.nodeId === nodeId && selected.id === item.id,
      )
    : undefined;
}

export function draftKey(selected: Selection | null) {
  return selected ? JSON.stringify([selected.nodeId, selected.id]) : "new";
}

export const blankDraft: Draft = { text: "", status: "idle" };

export function canSend(draft: Draft, online: boolean) {
  return (
    online &&
    (draft.status === "idle" || draft.status === "failed") &&
    !!draft.text.trim() &&
    Array.from(draft.text).length <= 4096
  );
}

// Commit a new chat's identity before sending. A failed second call now
// belongs to that chat and retrying it cannot create a duplicate chat.
export async function submitDraft(
  dispatch: Dispatch,
  target: string,
  selected: Selection | null,
  draft: Draft,
  created: (chat: Selection) => void,
  delivery?: Delivery,
): Promise<Draft> {
  if (
    (delivery && delivery.mode !== "send") ||
    !canSend(draft, !!target) ||
    (selected && target !== selected.nodeId)
  )
    return draft;
  const { text } = draft;
  let id = selected?.id;
  if (!id) {
    const title = Array.from(text.trim().replace(/\s+/gu, " "))
      .slice(0, 80)
      .join("");
    let result: Json;
    try {
      result = await dispatch(target, {
        plugin: "chats",
        action: "create",
        payload: { title },
      });
    } catch (reason) {
      return {
        text,
        status: reason === "outcome_unknown" ? "unknownCreate" : "failed",
      };
    }
    if (!isObject(result) || typeof result.id !== "string" || !result.id) {
      return { text, status: "unknownCreate" };
    }
    id = result.id;
    created({ id, nodeId: target });
    delivery?.created?.(id);
  }
  try {
    const sent = await dispatch(
      target,
      delivery?.action?.(id, text) ?? {
        plugin: "chats",
        action: "send",
        payload: { id, text },
      },
    );
    if (
      !isObject(sent) ||
      typeof sent.id !== "number" ||
      !Number.isSafeInteger(sent.id) ||
      sent.id < 1 ||
      sent.text !== text
    ) {
      return { text, status: "unknownSend" };
    }
    return blankDraft;
  } catch (reason) {
    return {
      text,
      status: reason === "outcome_unknown" ? "unknownSend" : "failed",
    };
  }
}

interface Message {
  id: number;
  text: string;
  createdAt: number;
  role: "user" | "assistant";
  turnId?: string;
}

export const LastReply = createContext<string | undefined>(undefined);

export interface Page {
  messages: Message[];
  hasMore: boolean;
}

function timestamp(value: Json | undefined): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 8.64e15
  );
}

function readChats(value: Json): Chat[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((chat) => {
    if (
      !isObject(chat) ||
      typeof chat.id !== "string" ||
      !chat.id ||
      typeof chat.title !== "string" ||
      !timestamp(chat.updatedAt)
    )
      return [];
    const count = chat.messageCount;
    return [
      {
        id: chat.id,
        title: chat.title,
        updatedAt: chat.updatedAt,
        messageCount:
          typeof count === "number" && Number.isSafeInteger(count) && count > 0
            ? count
            : 0,
      },
    ];
  });
}

export function chats(context: PluginContext) {
  return collection(context, "chats", readChats).sort(
    (a, b) =>
      b.item.updatedAt - a.item.updatedAt || a.nodeId.localeCompare(b.nodeId),
  );
}

export function targets({ state }: PluginContext) {
  const online = (state.plugins.get("chats") ?? [])
    .filter(({ online, value }) => online && Array.isArray(value))
    .map(({ nodeId }) => nodeId);
  return online.sort(
    (a, b) =>
      Number(b === state.local) - Number(a === state.local) ||
      a.localeCompare(b),
  );
}

export function readPage(value: Json): Page {
  if (
    !isObject(value) ||
    !Array.isArray(value.messages) ||
    value.messages.length > 20 ||
    typeof value.hasMore !== "boolean"
  )
    throw new Error("Invalid history");
  const messages: Message[] = [];
  for (const raw of value.messages) {
    const previous = messages.at(-1);
    if (
      !isObject(raw) ||
      typeof raw.id !== "number" ||
      !Number.isSafeInteger(raw.id) ||
      raw.id < 1 ||
      (previous && raw.id !== previous.id + 1) ||
      typeof raw.text !== "string" ||
      (raw.role !== undefined &&
        raw.role !== "user" &&
        raw.role !== "assistant") ||
      !timestamp(raw.createdAt)
    )
      throw new Error("Invalid message");
    messages.push({
      id: raw.id,
      text: raw.text,
      createdAt: raw.createdAt,
      role: raw.role ?? "user",
      ...(typeof raw.turnId === "string" && { turnId: raw.turnId }),
    });
  }
  if (value.hasMore && (!messages[0] || messages[0].id === 1))
    throw new Error("Missing history cursor");
  return { messages, hasMore: value.hasMore };
}

// Keep previously loaded pages when live updates overlap. After a long
// disconnection a gap needs a fresh cursor instead of a misleading timeline.
export function joinPages(older: Page, newer: Page): Page {
  const previous = older.messages.at(-1);
  const first = newer.messages[0];
  if (
    !previous ||
    !first ||
    previous.id + 1 < first.id ||
    older.messages[0].id >= first.id
  )
    return newer;
  return {
    messages: [
      ...older.messages.filter(({ id }) => id < first.id),
      ...newer.messages,
    ],
    hasMore: older.hasMore,
  };
}
