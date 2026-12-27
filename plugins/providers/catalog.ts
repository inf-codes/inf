import type { Dispatch } from "@inf.codes/plugin-sdk";
import { type Model, readModels } from "./model";

interface Entry {
  nodeId: string;
  result: Promise<Model[]>;
  expires?: number;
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

  load(
    nodeId: string,
    id: string,
    refresh = false,
    scope?: { chatId: string } | { projectId: string },
  ) {
    const now = this.now();
    for (const [key, entry] of this.entries)
      if (entry.expires !== undefined && entry.expires <= now)
        this.entries.delete(key);

    const key = JSON.stringify([nodeId, id, scope]);
    const current = this.entries.get(key);
    if (current && (!refresh || current.expires === undefined))
      return current.result;

    const entry: Entry = { nodeId, result: this.query(nodeId, id, scope) };
    this.entries.set(key, entry);
    entry.result.then(
      () => {
        entry.expires = this.now() + 30_000;
      },
      () => {
        if (this.entries.get(key) === entry) this.entries.delete(key);
      },
    );
    return entry.result;
  }

  private async query(
    nodeId: string,
    id: string,
    scope?: { chatId: string } | { projectId: string },
  ) {
    // Metadata only. Never retry a prompt, permission or cancellation here.
    for (let attempt = 0; ; attempt++) {
      try {
        return readModels(
          await this.dispatch(nodeId, {
            plugin: "providers",
            action: "models",
            payload: { id, ...scope },
          }),
        );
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
