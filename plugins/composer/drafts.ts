import { type Attachment, caption, checkIncoming, size } from "./files";
import { type Mention, moveMentions } from "./mentions";

export type Options = {
  model?: string;
  modelName?: string;
  effort?: string;
  serviceTier?: string;
  promptMode?: "plan";
  sessionOptions?: Record<string, boolean | string>;
};
export type Draft = Options & {
  text: string;
  mentions?: Mention[];
  attachments: Attachment[];
  operation?: {
    id: string;
    provider: string;
    method: "send" | "queue" | "steer";
    turnId?: string;
  };
  creationId?: string;
  createdChatId?: string;
  selectedProvider?: string;
  uncertain?: "creation" | "send" | "steer" | "reply";
  inFlight?: "creation" | "send" | "steer" | "reply";
  busy?: boolean;
  error?: string;
};

const empty: Draft = { text: "", attachments: [] };
const reattach = "Draft text restored. Please attach the files again.";

// Keep spoken and typed text even if a WebView cannot persist the files.
// Remove only markers that point to an actual attachment in this draft.
function withoutFiles(draft: Draft) {
  const text = draft.text.replace(
    /\[(?:File|Image) #(\d{1,2})\] ?/g,
    (token, n) => {
      const index = Number(n);
      const file = draft.attachments[index - 1];
      return file && token.trimEnd() === caption(file, index) ? "" : token;
    },
  );
  return {
    ...draft,
    text,
    mentions: draft.mentions && moveMentions(draft.text, text, draft.mentions),
    attachments: [],
    operation: undefined,
    missingAttachments: true,
  };
}

// Keep drafts separate across machines and between an agent question and the
// next message. Drafts never carry grants, even when restored or moved.
export class Drafts {
  #all = new Map<string, Draft>();
  #listeners = new Set<() => void>();
  subscribe = (notify: () => void) => {
    this.#listeners.add(notify);
    return () => this.#listeners.delete(notify);
  };
  get(key: string) {
    const current = this.#all.get(key);
    if (current) return current;
    let draft = empty;
    try {
      const raw = sessionStorage.getItem(key);
      if (raw) {
        const saved = JSON.parse(raw);
        if (
          typeof saved.text === "string" &&
          Array.isArray(saved.attachments)
        ) {
          checkIncoming(saved.attachments);
          const operation = saved.operation;
          draft = {
            text: saved.text,
            error: saved.missingAttachments === true ? reattach : undefined,
            mentions: Array.isArray(saved.mentions)
              ? saved.mentions.filter(
                  (m: Mention) =>
                    Number.isInteger(m?.start) &&
                    Number.isInteger(m.end) &&
                    (m.target?.kind === "agent" ||
                      m.target?.kind === "computer"),
                )
              : undefined,
            attachments: saved.attachments,
            model: typeof saved.model === "string" ? saved.model : undefined,
            effort: typeof saved.effort === "string" ? saved.effort : undefined,
            modelName:
              typeof saved.modelName === "string" ? saved.modelName : undefined,
            serviceTier:
              typeof saved.serviceTier === "string"
                ? saved.serviceTier
                : undefined,
            promptMode: saved.promptMode === "plan" ? "plan" : undefined,
            sessionOptions:
              saved.sessionOptions && typeof saved.sessionOptions === "object"
                ? saved.sessionOptions
                : undefined,
            creationId:
              typeof saved.creationId === "string"
                ? saved.creationId
                : undefined,
            createdChatId:
              typeof saved.createdChatId === "string"
                ? saved.createdChatId
                : undefined,
            selectedProvider:
              typeof saved.selectedProvider === "string"
                ? saved.selectedProvider
                : undefined,
            uncertain: saved.uncertain,
            operation:
              (operation?.method === "send" ||
                operation?.method === "queue" ||
                operation?.method === "steer") &&
              typeof operation.id === "string" &&
              typeof operation.provider === "string"
                ? operation
                : undefined,
          };
        }
      }
    } catch {
      /* WebViews may disallow storage. */
    }
    this.#all.set(key, draft);
    return draft;
  }

  moveToWorktree(from: string, to: string) {
    const source = this.get(from);
    const target = this.get(to);
    if (
      source.busy ||
      source.uncertain ||
      source.operation ||
      source.createdChatId ||
      target.text ||
      target.attachments.length ||
      target.busy ||
      target.operation
    )
      return;
    // The destination is new. Transfer the unsent input and model choice,
    // never a permission or a request for the previous folder.
    const {
      text,
      mentions,
      attachments,
      selectedProvider,
      model,
      modelName,
      effort,
      serviceTier,
      promptMode,
      sessionOptions,
    } = source;
    this.set(from, { text: "", attachments: [] });
    this.set(to, {
      text,
      mentions,
      attachments,
      selectedProvider,
      model,
      modelName,
      effort,
      serviceTier,
      promptMode,
      sessionOptions,
    });
  }

  set(key: string, value: Draft) {
    this.#all.set(key, value);
    const { busy, error, inFlight, ...persisted } = value;
    // Reloading during an RPC loses its receipt. Never silently replay an
    // in-flight prompt, queue entry, steer or one-time agent decision.
    if (inFlight) persisted.uncertain = inFlight;
    try {
      // A WebView's session quota is much smaller than a large file. Don't
      // stringify blobs or repeatedly rebuild a multi-megabyte draft on edits.
      const memoryOnly =
        value.attachments.some((file) => "blob" in file) ||
        value.attachments.reduce((n, file) => n + size(file), 0) >
          2 * 1024 * 1024;
      sessionStorage.setItem(
        key,
        JSON.stringify(
          memoryOnly || error === reattach
            ? withoutFiles(persisted)
            : persisted,
        ),
      );
    } catch {
      try {
        sessionStorage.setItem(key, "");
        if (persisted.attachments.length)
          sessionStorage.setItem(key, JSON.stringify(withoutFiles(persisted)));
      } catch {
        /* No storage. */
      }
    }
    for (const notify of this.#listeners) notify();
  }
}
