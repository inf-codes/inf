import {
  type Action,
  collection,
  type Dispatch,
  isObject,
  type Json,
  type PluginContext,
  type Sourced,
} from "@inf.codes/plugin-sdk";
import type { ModelSelector } from "@inf.codes/plugin-sdk/chat";
import { createContext, useContext } from "react";
import type { Selection } from "../workbench/context";
import {
  type Attachment,
  fileScopeMismatch,
  inlineFile,
  type LocalFile,
  messageText,
  readAttachments,
  uploadAttachments,
} from "./attachments";
import {
  type DraftSkills,
  type SkillMention,
  skillScope,
  submittedSkills,
} from "./skills";

interface Chat {
  archived?: boolean;
  pinned?: boolean;
  initialAgent?: { provider: string; model?: string };
  projectId?: string;
  id: string;
  title: string;
  updatedAt: number;
  messageCount: number;
}

export type ChatRow = Sourced<Chat>;

export interface Draft {
  skills?: DraftSkills;
  files?: LocalFile[];
  text: string;
  status:
    | "idle"
    | "sending"
    | "failed"
    | "uploadFailed"
    | "unknownSend"
    | "unknownCreate";
}

// Only an in-process plugin can contribute a delivery mechanism. It receives
// the text once, on submit, never on every keystroke.
export interface Delivery {
  selector?: ModelSelector;
  mode: "send" | "busy" | "blocked";
  commands?: () => Promise<
    { value: string; label: string; description?: string }[]
  >;
  action?: (id: string, text: string, skills?: SkillMention[]) => Action;
  created?: (id: string) => void;
}

export interface GroupSession {
  readonly group: string;
  readonly live: boolean;
}

interface ComposerScope {
  session?: GroupSession;
  projectId?: string;
  initialAgent?: Chat["initialAgent"];
  onProject?: (id?: string) => void;
  nodeId: string;
  id?: string;
  online: boolean;
  locked: boolean;
  insert: (text: string) => void;
  voiceBusy: (busy: boolean) => void;
  bind: (delivery: Delivery) => () => void;
}

export interface ChatSurface {
  chat?: ChatRow;
  selected: Selection | null;
  nodes: string[];
  recording: boolean;
  annotationsBlocked?: boolean;
  setAnnotationsBlocked?: (busy: boolean) => void;
  draft: Draft;
  delivery?: Delivery;
  update: (draft: Draft | ((previous: Draft) => Draft)) => void;
  onTarget?: (nodeId: string) => void;
  onSend: () => void;
}

// Timeline and meter consumers only display the current model and busy state.
// Action callbacks belong to the draft, and can change on each navigation.
type ChatInfo = Pick<ChatSurface, "chat" | "selected"> & {
  delivery?: {
    mode: Delivery["mode"];
    selector?: Pick<ModelSelector, "choice">;
  };
};
export const SurfaceContext = createContext<ChatInfo | ChatSurface | null>(
  null,
);
export function useChatSurface() {
  const value = useContext(SurfaceContext);
  if (!value) throw Error("Missing chat surface");
  return value;
}

export const DraftContext = createContext<ChatSurface | null>(null);

export function useDraftSurface() {
  const value = useContext(DraftContext);
  if (!value) throw Error("Missing chat draft");
  return value;
}

export const SteerContext = createContext<
  ((action: (text: string) => Action) => void) | undefined
>(undefined);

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

export function draftKey(selected: Selection | null, group = "") {
  // Subagents share the parent draft. A new draft stays in the same group
  // while the user explicitly changes its destination.
  return JSON.stringify([group, selected?.nodeId, selected?.id]);
}

export const blankDraft: Draft = { text: "", status: "idle" };

function fitsMessage(text: string) {
  // A code point occupies one or two UTF-16 code units. Count only when
  // the cheap length check cannot decide which side of the limit we are on.
  return (
    text.length <= 4096 ||
    (text.length <= 8192 && Array.from(text).length <= 4096)
  );
}

export function canSend(draft: Draft, online: boolean) {
  return (
    online &&
    (draft.status === "idle" ||
      draft.status === "failed" ||
      draft.status === "uploadFailed") &&
    (!!draft.text.trim() || !!draft.files?.length) &&
    fitsMessage(messageText(draft))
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
  projectId?: string,
  session?: GroupSession,
): Promise<Draft> {
  if (
    selected?.subagent ||
    (delivery && delivery.mode !== "send") ||
    !canSend(draft, !!target) ||
    fileScopeMismatch(draft.files, target, projectId) ||
    (draft.skills &&
      (!delivery?.action ||
        draft.skills.scope !==
          skillScope(
            target,
            projectId,
            delivery.selector?.choice?.provider,
          ))) ||
    (selected && target !== selected.nodeId)
  )
    return draft;
  // The same bridge can point to another group between any two awaits.
  // Check each chunk as well as the final send, even after a round trip.
  const call: Dispatch = (node, action) =>
    session?.live === false
      ? Promise.reject("offline")
      : dispatch(node, action);
  const text = messageText(draft);
  let id = selected?.id;
  if (!id) {
    const title = Array.from(
      (
        (draft.files?.length
          ? draft.text.replaceAll(inlineFile, " ")
          : text
        ).trim() ||
        draft.files?.[0]?.name ||
        ""
      ).replace(/\s+/gu, " "),
    )
      .slice(0, 80)
      .join("");
    let result: Json;
    try {
      result = await call(target, {
        plugin: "chats",
        action: "create",
        payload: { title, ...(projectId && { projectId }) },
      });
    } catch (reason) {
      return {
        ...draft,
        status: reason === "outcome_unknown" ? "unknownCreate" : "failed",
      };
    }
    if (!isObject(result) || typeof result.id !== "string" || !result.id) {
      return { ...draft, status: "unknownCreate" };
    }
    id = result.id;
    created({ id, nodeId: target });
    if (session?.live === false) return { ...draft, status: "failed" };
    delivery?.created?.(id);
  }
  const message = delivery?.action?.(id, text, submittedSkills(draft)) ?? {
    plugin: "chats",
    action: "send",
    payload: { id, text },
  };
  let action: Action;
  try {
    action = await uploadAttachments(
      call,
      target,
      id,
      message,
      draft.files ?? [],
    );
  } catch {
    // At this point no send was attempted, so retrying the upload is safe.
    return { ...draft, status: "uploadFailed" };
  }
  try {
    const sent = await call(target, action);
    if (
      !isObject(sent) ||
      typeof sent.id !== "number" ||
      !Number.isSafeInteger(sent.id) ||
      sent.id < 1 ||
      sent.text !== text ||
      (draft.files?.length &&
        !confirmedAttachments(sent.attachments, action.payload, draft.files))
    ) {
      return { ...draft, status: "unknownSend" };
    }
    return blankDraft;
  } catch (reason) {
    return {
      ...draft,
      status: reason === "outcome_unknown" ? "unknownSend" : "failed",
    };
  }
}

function confirmedAttachments(
  value: Json | undefined,
  payload: Json | undefined,
  files: LocalFile[],
) {
  if (!isObject(payload) || !Array.isArray(payload.attachments)) return false;
  const ids = payload.attachments;
  try {
    const saved = readAttachments(value);
    return (
      saved.length === files.length &&
      saved.every(
        (item, i) =>
          item.id === ids[i] &&
          item.size === files[i].size &&
          item.name === files[i].name &&
          item.mimeType === files[i].mimeType,
      )
    );
  } catch {
    return false;
  }
}

export async function steerDraft(
  dispatch: Dispatch,
  nodeId: string,
  draft: Draft,
  action: (text: string) => Action,
): Promise<Draft> {
  if (draft.files?.length || draft.skills || !canSend(draft, !!nodeId))
    return draft;
  try {
    const result = await dispatch(nodeId, action(draft.text));
    return result === true
      ? blankDraft
      : { text: draft.text, status: "unknownSend" };
  } catch (reason) {
    return {
      text: draft.text,
      status: reason === "outcome_unknown" ? "unknownSend" : "failed",
    };
  }
}

export interface Message {
  attachments?: Attachment[];
  hasControl?: boolean;
  origin?: { taskId: string; senderId: string; title: string };
  id: number;
  text: string;
  createdAt: number;
  role: "user" | "assistant";
  turnId?: string;
}

export const SavedReply = createContext<Message | undefined>(undefined);

export const LastReply = createContext<string | undefined>(undefined);

export const messagePageSize = 20;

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
    const agent = chat.initialAgent;
    return [
      {
        id: chat.id,
        ...(chat.archived === true && { archived: true }),
        ...(chat.pinned === true && { pinned: true }),
        ...(isObject(agent) &&
          typeof agent.provider === "string" && {
            initialAgent: {
              provider: agent.provider,
              ...(typeof agent.model === "string" && { model: agent.model }),
            },
          }),
        ...(typeof chat.projectId === "string" &&
          chat.projectId && { projectId: chat.projectId }),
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
    value.messages.length > messagePageSize ||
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
    const attachments = readAttachments(raw.attachments);
    messages.push({
      ...(attachments.length > 0 && { attachments }),
      id: raw.id,
      text: raw.text,
      createdAt: raw.createdAt,
      role: raw.role ?? "user",
      ...(raw.role === "assistant" &&
        raw.hasControl === true && { hasControl: true }),
      ...(raw.role === "user" &&
        isObject(raw.origin) &&
        typeof raw.origin.taskId === "string" &&
        typeof raw.origin.senderId === "string" &&
        typeof raw.origin.title === "string" && {
          origin: {
            taskId: raw.origin.taskId,
            senderId: raw.origin.senderId,
            title: raw.origin.title,
          },
        }),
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
