import { MetadataCache } from "./metadata";

export interface Project {
  id: string;
  name: string;
  path: string;
  canCreateWorktree?: boolean;
}
export interface Workspace {
  isWorktree?: boolean;
  id: string;
  projectId: string;
  path: string;
}
export interface Chat {
  id: string;
  workspaceId: string;
  parentChatId?: string;
  title: string;
  revision: number;
  pinned?: boolean;
  hasMore?: boolean;
  archived?: boolean;
  createdAt?: number;
  updatedAt?: number;
}
export interface Attachment {
  name: string;
  mime: string;
  data: string;
}
export interface Activity {
  id: string;
  kind: string;
  title: string;
  detail?: string;
  status?: string;
  offset?: number;
  order?: number;
  startedAt?: number;
  endedAt?: number;
  command?: string;
  cwd?: string;
  exitCode?: number;
  agentId?: string;
  tool?: string;
  paths?: string[];
}
export type Question = {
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
};
export type Subagent = {
  id: string;
  name: string;
  status: string;
  task?: string;
  result?: string;
};
export interface Turn {
  /** Core-recorded plugin call chain, separated by "/". Legacy copies report "fork". */
  initiator?: string;
  origin?: { chatId: string; title: string; messageId: string; taskId: string };
  id: string;
  chatId: string;
  status:
    | "running"
    | "queued"
    | "waiting_for_input"
    | "completed"
    | "cancelled"
    | "failed"
    | "interrupted";
  providerId: string;
  createdAt?: number;
  model?: string;
  effort?: string;
  permission?: "read-only" | "workspace-write" | "auto" | "full";
  serviceTier?: string;
  promptMode?: "plan";
  sessionOptions?: Record<string, boolean | string>;
  choices?: string[];
  attachments?: Omit<Attachment, "data">[];
  images?: Omit<Attachment, "data">[];
  attachmentsChunked?: boolean;
  imagesChunked?: boolean;
  activities?: Activity[];
  subagents?: Subagent[];
  questions?: Question[];
  steers?: string[];
  canSteer?: boolean;
  retryOf?: string;
  usage?: { used: number; limit: number; input?: number; output?: number };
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
/** Display fields shared by server plugins and UI manifests. */
export interface PluginMetadata {
  name?: string;
  description?: string;
  author?: string;
  category?: string;
  icon?: string;
  usage?: string;
  readme?: string;
  keywords?: string[];
  screenshots?: string[] | Record<string, string[]>;
}
export type SkillSummary = { name: string; description: string };
export type PluginRequirement = Pick<
  PluginMetadata,
  "name" | "description" | "author" | "category" | "icon"
> & {
  id: string;
  kind: "Interface" | "Server" | "Interface + Server";
  version: string;
  target: "client" | "computer";
  current?: string;
  minimum?: string;
};
export type OfficialStatus = {
  active: number;
  localOnly?: boolean;
  refreshIntervalSeconds?: number;
  pending: number | null;
  failed: boolean;
  waiting?: string[];
  blocked?: PluginRequirement[];
};
export interface Snapshot {
  official?: OfficialStatus;
  identity: { nodeId: string; deviceId: string; networkId: string };
  viewsRevision?: number;
  projects: Project[];
  workspaces: Workspace[];
  chats: Chat[];
  turns: Turn[];
  messages: Message[];
  plugins: (PluginMetadata & {
    id: string;
    version: string;
    unified?: boolean;
    official?: boolean;
    skills?: SkillSummary[];
    methods?: string[];
    enabled?: boolean;
    required?: boolean;
    configured?: boolean;
    bindingRevision?: number;
    permissions: string[];
    provider?: { id: string; name: string } | null;
  })[];
  cursor: number;
}

type Params = Record<string, unknown>;
export type Transport = (method: string, params: Params) => Promise<unknown>;
export interface Network {
  lanAddress?: string;
  deviceId: string;
  displayName?: string;
  joinOnOpen?: boolean;
  nodeId: string;
  networkId: string;
  configured: boolean;
  relayUrl?: string;
  relayConnected?: boolean;
  mobile?: boolean;
  canReconnect?: boolean;
  owner: boolean;
  pairingError?: string | null;
  peers: {
    deviceId: string;
    displayName?: string;
    fingerprint?: string;
    role: "node" | "client";
    online: boolean;
    owner?: boolean;
  }[];
}
type Connection = {
  state: Snapshot | null;
  error: string | null;
  selected: string | null;
  changedPlugins?: readonly string[];
};

export function errorMessage(error: unknown): string {
  if (error && typeof error === "object") {
    if (
      "message" in error &&
      typeof error.message === "string" &&
      error.message
    )
      return error.message;
    if ("code" in error && typeof error.code === "string" && error.code)
      return error.code;
    return "Request failed";
  }
  return String(error);
}

// All views in one client session observe the same ordered snapshots.
// No commands are replayed on reconnect.
export class Client {
  readonly metadata = new MetadataCache();
  readonly #transport: Transport;
  #connection: Connection = { state: null, error: null, selected: null };
  #switch = 0;
  #listeners = new Set<() => void>();
  #pending = Promise.resolve();

  constructor(
    transport: Transport,
    private mobile = false,
  ) {
    this.#transport = transport;
  }

  getSnapshot = () => this.#connection;
  local = <T = unknown>(method: string, params: Params): Promise<T> =>
    this.#transport(method, params) as Promise<T>;

  query = <T = unknown>(method: string, params: Params): Promise<T> =>
    this.#route(this.#connection.selected, method, params) as Promise<T>;

  #route = (peer: string | null, method: string, params: Params) =>
    peer === null
      ? this.#transport(method, params)
      : this.#transport("network.call", { peer, method, params });

  selectNode = async (peer: string | null) => {
    const token = ++this.#switch;
    const state = (await this.#route(peer, "state.snapshot", {})) as Snapshot;
    if (token !== this.#switch) return;
    this.#connection = { state, selected: peer, error: null };
    this.#pending = Promise.resolve();
    for (const notify of this.#listeners) notify();
  };
  subscribe = (notify: () => void) => {
    this.#listeners.add(notify);
    return () => this.#listeners.delete(notify);
  };

  refresh = (poll = false): Promise<void> => {
    this.#pending = this.#pending.then(async () => {
      const current = this.#connection;
      const { state, error, selected } = current;
      try {
        if (this.mobile && selected === null) {
          const network = await this.local<Network>("network.list", {});
          const peer = network.peers.find((p) => p.online && p.role === "node");
          if (!peer || current !== this.#connection) return;
          await this.selectNode(peer.deviceId);
          return;
        }
        let changedPlugins: string[] | undefined;
        if (poll && state && !error) {
          const events = (await this.#route(selected, "events.list", {
            after: state.cursor,
          })) as { seq: number; kind?: string; data?: { plugin?: string } }[];
          if (!events.length) return;
          changedPlugins = events.flatMap(({ kind, data }) =>
            kind === "plugin.changed" && typeof data?.plugin === "string"
              ? [data.plugin]
              : [],
          );
        }
        const next = (await this.#route(
          selected,
          "state.snapshot",
          {},
        )) as Snapshot;
        if (this.#connection !== current) return;
        this.#connection = {
          state: next,
          error: null,
          selected,
          ...(changedPlugins?.length && { changedPlugins }),
        };
      } catch (reason) {
        const message = errorMessage(reason);
        if (this.#connection !== current || error === message) return;
        this.#connection = { state, error: message, selected };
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
    const { selected } = this.#connection;
    const result = await this.#route(selected, method, params);
    if (selected === this.#connection.selected) await this.refresh();
    return result as T;
  };

  plugin = <T = unknown>(plugin: string, method: string, params: Params) =>
    this.call<T>("plugin.call", { plugin, method, params });
}
