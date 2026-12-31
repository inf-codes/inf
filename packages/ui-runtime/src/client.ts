export interface Project {
  id: string;
  name: string;
  path: string;
}
export interface Workspace {
  id: string;
  projectId: string;
  path: string;
}
export interface Chat {
  id: string;
  workspaceId: string;
  title: string;
  revision: number;
}
export interface Turn {
  id: string;
  chatId: string;
  status:
    | "running"
    | "waiting_for_input"
    | "completed"
    | "cancelled"
    | "failed"
    | "interrupted";
  providerId: string;
  question?: string | null;
  interactionId?: string | null;
  error?: string | null;
}
export interface Message {
  id: string;
  chatId: string;
  turnId: string;
  role: "user" | "assistant";
  text: string;
}
export interface Snapshot {
  identity: { nodeId: string; deviceId: string; networkId: string };
  projects: Project[];
  workspaces: Workspace[];
  chats: Chat[];
  turns: Turn[];
  messages: Message[];
  plugins: { id: string; version: string; permissions: string[] }[];
  cursor: number;
}

type Params = Record<string, unknown>;
export type Transport = (method: string, params: Params) => Promise<unknown>;
type Connection = { state: Snapshot | null; error: string | null };

export function errorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    return String(error.message);
  }
  return String(error);
}

// All views in one client session observe the same ordered snapshots.
// No commands are replayed on reconnect.
export class Client {
  readonly #transport: Transport;
  #connection: Connection = { state: null, error: null };
  #listeners = new Set<() => void>();
  #pending = Promise.resolve();

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  getSnapshot = () => this.#connection;
  subscribe = (notify: () => void) => {
    this.#listeners.add(notify);
    return () => this.#listeners.delete(notify);
  };

  refresh = (poll = false): Promise<void> => {
    this.#pending = this.#pending.then(async () => {
      const { state, error } = this.#connection;
      try {
        if (poll && state && !error) {
          const events = (await this.#transport("events.list", {
            after: state.cursor,
          })) as { seq: number }[];
          if (!events.length) return;
        }
        const next = (await this.#transport("state.snapshot", {})) as Snapshot;
        this.#connection = { state: next, error: null };
      } catch (reason) {
        const message = errorMessage(reason);
        if (error === message) return;
        this.#connection = { state, error: message };
      }
      for (const notify of this.#listeners) notify();
    });
    return this.#pending;
  };

  start(interval = 600) {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await this.refresh(true);
      if (!closed) timer = setTimeout(poll, interval);
    };
    void poll();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }

  call = async <T = unknown>(method: string, params: Params): Promise<T> => {
    const result = await this.#transport(method, params);
    await this.refresh();
    return result as T;
  };

  plugin = <T = unknown>(plugin: string, method: string, params: Params) =>
    this.call<T>("plugin.call", { plugin, method, params });
}
