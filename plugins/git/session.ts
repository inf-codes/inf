import {
  type Client,
  errorMessage,
  type Selection,
  type Snapshot,
} from "@inf.codes/ui-runtime";
import type { History, Patch, Status, Target } from "./contract";

export const id = "inf.git";
type Query = Client["query"];
type State = {
  status?: Status;
  error?: string;
  refreshing: boolean;
  version: number;
  target: Target;
  path?: string;
};

export function sessionKey(
  state: Snapshot,
  { workspace, chat, draft }: Selection,
) {
  return JSON.stringify([
    state.identity.networkId,
    state.identity.nodeId,
    workspace?.id,
    chat?.id,
    draft?.id,
  ]);
}

// The header, composer and review pane subscribe to the same working tree.
// Keep the draft callback scoped to this node, chat and workspace.
export class Review {
  private state: State = { refreshing: false, version: 0, target: {} };
  private listeners = new Set<() => void>();
  private generation = 0;
  private queued = false;
  private insert?: (text: string) => boolean;

  constructor(
    readonly key: string,
    private workspaceId: string,
    private query: Query,
  ) {}

  snapshot = () => this.state;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
      if (!this.listeners.size) {
        this.generation++;
        this.queued = false;
        this.state = {
          ...this.state,
          status: undefined,
          error: undefined,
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
    return this.query<T>("plugin.call", {
      plugin: id,
      method,
      params: { workspaceId: this.workspaceId, ...params },
    });
  }
  status(target: Target) {
    return this.call<Status>("status", target);
  }
  history() {
    return this.call<History>("history", {});
  }
  patch(target: Target, path: string) {
    return this.call<Patch>("diff", { ...target, path });
  }
  check(target: Target, path: string) {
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
  refresh = async () => {
    if (!this.listeners.size) return;
    if (this.state.refreshing) {
      this.queued = true;
      return;
    }
    const generation = this.generation;
    this.update({ refreshing: true });
    let result: Partial<State>;
    try {
      result = { status: await this.status({}), error: undefined };
    } catch (reason) {
      result = { status: undefined, error: errorMessage(reason) };
    }
    if (generation !== this.generation) return;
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

// A retained panel can return to the same file after a chat switch. No patch,
// text, callback or status is retained when the last consumer unmounts.
export function sessions() {
  const clients = new WeakMap<Query, Map<string, Review>>();
  return (key: string, workspaceId: string, query: Query) => {
    let list = clients.get(query);
    if (!list) {
      list = new Map();
      clients.set(query, list);
    }
    const session = list.get(key) ?? new Review(key, workspaceId, query);
    list.delete(key);
    list.set(key, session);
    if (list.size > 64) list.delete(list.keys().next().value ?? "");
    return session;
  };
}
