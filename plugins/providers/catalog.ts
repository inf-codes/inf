import type { Dispatch } from "@inf.codes/plugin-sdk";
import type { ModelLoader } from "@inf.codes/plugin-sdk/chat";
import type { GroupSession } from "../chats/model";
import { type Model, readModels } from "./model";

const FRESH_MS = 30_000;
const RETAIN_MS = 10 * 60_000;
const MAX_CACHED = 32;

interface Scope {
  session?: GroupSession;
  chatId?: string;
  projectId?: string;
}

// The node resolves an existing chat to its immutable project. New chats in
// that same workspace can reuse the list without launching another CLI.
function cacheKey(nodeId: string, id: string, scope?: Scope) {
  return JSON.stringify([
    scope?.session?.group ?? "",
    nodeId,
    id,
    scope?.projectId ?? null,
  ]);
}

interface Snapshot {
  models: Model[];
  savedAt: number;
}

interface Entry {
  nodeId: string;
  session?: GroupSession;
  result: Promise<Model[]>;
  snapshot?: Snapshot;
  pending: boolean;
}

const clients = new WeakMap<Dispatch, ModelCatalog>();

// Settings, the chat menu and a StrictMode remount must share a single CLI
// query. Keep the scope tied to the bridge, computer and provider together.
export function catalog(dispatch: Dispatch) {
  let client = clients.get(dispatch);
  if (!client) {
    client = new ModelCatalog(dispatch);
    clients.set(dispatch, client);
  }
  return client;
}

// Claim no more than half of the host's four metadata slots. Search,
// refresh and diagnostics can still run while a slow CLI is starting.
export async function warmModels(
  load: ModelLoader,
  node: string,
  ids: readonly string[],
  signal: AbortSignal,
) {
  const queue = ids.values();
  async function next() {
    while (!signal.aborted) {
      const entry = queue.next();
      if (entry.done) return;
      try {
        await load(node, entry.value, false);
      } catch {
        // Only a visible picker should surface a failed lookup.
      }
    }
  }
  await Promise.all([next(), next()]);
}

export class ModelCatalog {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly dispatch: Dispatch,
    private readonly wait = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms)),
    private readonly now = Date.now,
  ) {}

  invalidate(nodeId: string) {
    for (const [key, entry] of this.entries)
      if (entry.nodeId === nodeId) this.entries.delete(key);
  }

  peek(nodeId: string, id: string, scope?: Scope) {
    const saved = this.entries.get(cacheKey(nodeId, id, scope))?.snapshot;
    return saved && this.now() - saved.savedAt < RETAIN_MS
      ? saved.models
      : undefined;
  }

  loader(scope?: Scope): ModelLoader {
    return Object.assign(
      (node: string, id: string, refresh: boolean) =>
        this.load(node, id, refresh, scope),
      { peek: (node: string, id: string) => this.peek(node, id, scope) },
    );
  }

  load(nodeId: string, id: string, refresh = false, scope?: Scope) {
    const now = this.now();
    const key = cacheKey(nodeId, id, scope);
    const current = this.entries.get(key);
    if (
      current &&
      (current.pending
        ? current.session?.live !== false
        : !refresh &&
          current.snapshot &&
          now - current.snapshot.savedAt < FRESH_MS)
    )
      return current.result;

    const entry: Entry = {
      nodeId,
      session: scope?.session,
      pending: true,
      result: this.query(nodeId, id, scope),
      snapshot: current?.snapshot,
    };
    this.entries.set(key, entry);
    entry.result.then(
      (models) => {
        if (this.entries.get(key) !== entry) return;
        this.entries.delete(key);
        entry.pending = false;
        entry.snapshot = { models, savedAt: this.now() };
        this.entries.set(key, entry);
        this.trim();
      },
      () => {
        if (this.entries.get(key) !== entry) return;
        // A failed refresh must neither evict good models nor be cached.
        if (current?.snapshot && this.peek(nodeId, id, scope))
          this.entries.set(key, {
            nodeId,
            snapshot: current.snapshot,
            result: Promise.resolve(current.snapshot.models),
            pending: false,
          });
        else this.entries.delete(key);
      },
    );
    return entry.result;
  }

  private trim() {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (
        !entry.pending &&
        (this.entries.size > MAX_CACHED ||
          !entry.snapshot ||
          now - entry.snapshot.savedAt >= RETAIN_MS)
      )
        this.entries.delete(key);
    }
  }

  private async query(nodeId: string, id: string, scope?: Scope) {
    const requireSession = () => {
      if (scope?.session?.live === false) throw "offline";
    };
    // Metadata only. Never retry a prompt, permission or cancellation here.
    for (let attempt = 0; ; attempt++) {
      // Reusing an owner ID after a group switch must not send the previous
      // group's project or chat ID on a delayed metadata retry.
      requireSession();
      try {
        const reply = await this.dispatch(nodeId, {
          plugin: "providers",
          action: "models",
          payload: {
            id,
            ...(scope?.chatId
              ? { chatId: scope.chatId }
              : scope?.projectId && { projectId: scope.projectId }),
          },
        });
        requireSession();
        return readModels(reply);
      } catch (reason) {
        const retries =
          reason === "busy"
            ? 2
            : reason === "failed" || reason === "outcome_unknown"
              ? 1
              : 0;
        if (attempt >= retries) throw reason;
        await this.wait(attempt === 0 ? 250 : 750);
      }
    }
  }
}
