import {
  type Client,
  errorMessage,
  type Selection,
  type Snapshot,
} from "@inf.codes/ui-runtime";
import {
  type History,
  type Patch,
  type Status,
  type Target,
  targetKey,
} from "./contract";

export const id = "inf.git";
type Query = Client["query"];
type State = {
  status?: Status;
  error?: string;
  history?: History;
  historyError?: string;
  refreshing: boolean;
  version: number;
  target: Target;
  path?: string;
};

type Host = Pick<Client, "query" | "metadata">;
const FRESH_MS = 1500;
const hidden = () => typeof document !== "undefined" && document.hidden;

// The header, composer and review pane subscribe to the same working tree.
// Keep the draft callback scoped to this node, chat and workspace.
export class Review {
  private state: State = { refreshing: false, version: 0, target: {} };
  private listeners = new Set<() => void>();
  private generation = 0;
  private queued = false;
  // Keep only the last requested file, never place source text in metadata.
  private preview?: {
    key: string;
    request: Promise<Patch>;
    data?: Patch;
    expires: number;
  };
  private insert?: (text: string) => boolean;

  constructor(
    readonly key: string,
    private workspaceId: string,
    private host: Host,
    private scope: string,
    private files: boolean,
  ) {}

  private get statusKey() {
    return `${this.scope}/status`;
  }
  private get historyKey() {
    return `${this.scope}/history`;
  }

  snapshot = () => this.state;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
      if (!this.listeners.size) {
        this.generation++;
        this.queued = false;
        if (this.state.refreshing)
          this.host.metadata.invalidate(this.statusKey);
        this.preview = undefined;
        this.state = {
          ...this.state,
          status: undefined,
          error: undefined,
          history: undefined,
          historyError: undefined,
          refreshing: false,
        };
      }
    };
  };

  private update(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const notify of this.listeners) notify();
  }
  open(target: Target, path?: string) {
    this.update({ target, path });
  }
  bind(insert: (text: string) => boolean) {
    this.insert = insert;
    return () => {
      if (this.insert === insert) this.insert = undefined;
    };
  }
  add(text: string) {
    return !!text && this.insert?.(text) === true;
  }
  private call<T>(method: string, params: object) {
    return this.host.query<T>("plugin.call", {
      plugin: id,
      method,
      params: { workspaceId: this.workspaceId, ...params },
    });
  }
  status(target: Target) {
    return this.call<Status>("status", target);
  }
  history(force = false) {
    return this.host.metadata.load(
      this.historyKey,
      () => this.call<History>("history", {}),
      force,
    );
  }
  private async readHistory(force: boolean) {
    const generation = this.generation;
    const cached = this.host.metadata.peek<History>(this.historyKey);
    if (!this.state.history && cached) this.update({ history: cached });
    try {
      const history = await this.history(force);
      if (
        generation === this.generation &&
        (this.state.history !== history || this.state.historyError)
      )
        this.update({ history, historyError: undefined });
    } catch (reason) {
      if (generation === this.generation)
        this.update({ historyError: errorMessage(reason) });
    }
  }
  // Mount, hover, keyboard focus and opening the pane all share these reads.
  // Actual changes (Core events, writes and manual refresh) bypass freshness.
  prepare = (force = false) => {
    if (!this.listeners.size || hidden()) return;
    const status =
      !force && this.host.metadata.peek<Status>(this.statusKey, FRESH_MS);
    if (!status) {
      if (!this.state.refreshing || force) void this.refresh(force);
    } else if (!this.state.refreshing && status !== this.state.status) {
      this.update({ status, error: undefined });
    }
    void this.readHistory(force);
  };
  private cached(target: Target, path: string) {
    const cached = this.preview;
    return cached &&
      cached.key === JSON.stringify([targetKey(target), path]) &&
      Date.now() < cached.expires
      ? cached
      : undefined;
  }
  peek(target: Target, path: string) {
    return this.cached(target, path)?.data;
  }
  patch(target: Target, path: string) {
    if (!this.files && targetKey(target) === "local")
      return Promise.reject(
        Error("Enable Workspace files to preview working tree changes."),
      );
    const current = this.cached(target, path);
    if (current) return current.request;
    const request = this.call<Patch>("diff", { ...target, path });
    this.preview = {
      key: JSON.stringify([targetKey(target), path]),
      request,
      expires: Infinity,
    };
    request.then(
      (data) => {
        if (this.preview?.request === request) {
          this.preview.data = data;
          this.preview.expires = Date.now() + FRESH_MS;
        }
      },
      () => {
        if (this.preview?.request === request) this.preview = undefined;
      },
    );
    return request;
  }
  preload(target: Target, path: string) {
    // Rapid keyboard navigation should never queue one request per row.
    // Opening the file still reads it immediately through patch().
    if (
      !this.listeners.size ||
      hidden() ||
      (this.preview && !this.preview.data)
    )
      return;
    void this.patch(target, path).catch(() => {});
  }
  check(target: Target, path: string) {
    if (!this.files && targetKey(target) === "local")
      return Promise.reject(Error("Workspace files is unavailable."));
    return this.call<{ revision: string }>("diff", {
      ...target,
      path,
      revisionOnly: true,
    });
  }
  async mark(target: Target, path: string, revision: string, viewed: boolean) {
    const generation = this.generation;
    await this.call("viewed", { ...target, path, revision, viewed });
    if (generation === this.generation) void this.refresh();
  }
  refresh = async (refreshingHistory = false) => {
    if (!this.listeners.size || hidden()) return;
    if (this.state.refreshing) {
      this.queued = true;
      return;
    }
    const generation = this.generation;
    this.preview = undefined;
    this.update({ refreshing: true });
    let result: Partial<State>;
    try {
      result = {
        status: await this.host.metadata.load(
          this.statusKey,
          () => this.status({}),
          true,
        ),
        error: undefined,
      };
    } catch (reason) {
      result = { status: undefined, error: errorMessage(reason) };
    }
    if (generation !== this.generation) return;
    if (
      !refreshingHistory &&
      !hidden() &&
      result.status &&
      this.state.status &&
      this.state.status.branch !== result.status.branch
    )
      void this.readHistory(true);
    if (result.error) this.host.metadata.invalidate(this.statusKey);
    this.update({
      ...result,
      refreshing: false,
      version: this.state.version + 1,
    });
    if (this.queued) {
      this.queued = false;
      void this.refresh();
    }
  };
}

// The workspace metadata is shared across chats on this node. A retained panel
// remembers the selected file but drops its patch when the last view unmounts.
export function sessions() {
  const clients = new WeakMap<Query, Map<string, Review>>();
  return (
    state: Snapshot,
    { workspace, chat, draft }: Selection,
    { query, metadata }: Host,
  ) => {
    const plugin = state.plugins.find(
      (item) => item.id === id && item.enabled !== false,
    );
    if (!workspace || !plugin) return;
    const files = state.plugins.some(
      (item) => item.id === "inf.files" && item.enabled !== false,
    );
    const scope = metadata.key(
      state.identity,
      plugin,
      JSON.stringify([workspace.projectId, workspace.id, workspace.path]),
    );
    const key = JSON.stringify([scope, files, chat?.id, draft?.id]);
    let list = clients.get(query);
    if (!list) {
      list = new Map();
      clients.set(query, list);
    }
    const session =
      list.get(key) ??
      new Review(key, workspace.id, { query, metadata }, scope, files);
    list.delete(key);
    list.set(key, session);
    if (list.size > 64) list.delete(list.keys().next().value ?? "");
    return session;
  };
}
