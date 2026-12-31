import { type Attachment, checkIncoming } from "./files";

export type Options = {
  model?: string;
  modelName?: string;
  effort?: string;
  serviceTier?: string;
  promptMode?: "plan";
  sessionOptions?: Record<string, boolean | string>;
};
export type Draft = Options & {
  permission?: "workspace-write" | "read-only" | "full" | "auto";
  text: string;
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

// Keep drafts separate across machines and between an agent question and the
// next message. Refreshing a tab never restores a temporary write permission.
export class Drafts {
  #all = new Map<string, Draft>();
  #connection?: string;
  // Full access follows the chat on this live connection. Other write modes
  // belong to one unsent draft. Never restore grants from storage.
  bindConnection(connection?: string) {
    if (connection && this.#connection === connection) return;
    this.#connection = connection;
    for (const [key, draft] of this.#all) {
      if (draft.permission) this.set(key, { ...draft, permission: undefined });
    }
  }
  // Read the live grant, not the snapshot captured before an async request.
  chatPermission(key: string): "full" | undefined {
    return this.get(key).permission === "full" ? "full" : undefined;
  }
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
    try {
      const { busy, error, permission, inFlight, ...persisted } = value;
      // Reloading during an RPC loses its receipt. Never silently replay an
      // in-flight prompt, queue entry, steer or one-time agent decision.
      if (inFlight) persisted.uncertain = inFlight;
      sessionStorage.setItem(key, JSON.stringify(persisted));
    } catch {
      // A large set of screenshots may exceed the session quota. Avoid
      // reviving an obsolete draft on reload, retaining the new one in memory.
      try {
        sessionStorage.setItem(key, "");
      } catch {
        /* No storage. */
      }
    }
    for (const notify of this.#listeners) notify();
  }
}
