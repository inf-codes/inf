import type { Dispatch } from "@inf.codes/plugin-sdk";
import { readReport } from "../providers/diagnostics";

export type Report = ReturnType<typeof readReport>;
type Reports = ReadonlyMap<string, Report>;

// The drawer may unmount while its server is still fetching limits.
// Share only parsed reports within the lifetime of the current connection.
class Batch {
  private listeners = new Set<() => void>();
  private state: { reports: Reports; loading: boolean } = {
    reports: new Map(),
    loading: false,
  };
  private expires = 0;
  private active = true;

  constructor(
    readonly key: string,
    readonly group: string,
    private dispatch: Dispatch,
    private node: string,
    private ids: string[],
  ) {}

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(loading: boolean, reports = this.state.reports) {
    this.state = { loading, reports };
    for (const listener of this.listeners) listener();
  }

  retire() {
    this.active = false;
    this.publish(false, new Map());
  }

  async load(force = false) {
    if (
      !this.active ||
      !this.ids.length ||
      this.state.loading ||
      (!force && Date.now() < this.expires)
    )
      return;
    this.publish(true);
    const queue = this.ids.values();
    const worker = async () => {
      for (const id of queue) {
        let report: Report;
        try {
          const value = await this.dispatch(this.node, {
            plugin: "providers",
            action: "usage",
            payload: { id },
          });
          report = readReport("usage", value);
        } catch {
          report = { kind: "failed" };
        }
        // A shared dispatch can now target a different group with the same
        // server ID. Neither publish its predecessor's reply nor issue the
        // next request from that predecessor's queue.
        if (!this.active) return;
        this.publish(true, new Map(this.state.reports).set(id, report));
      }
    };
    // Leave room for the composer's model requests on the same server.
    await Promise.all([worker(), worker()]);
    if (!this.active) return;
    this.expires = Date.now() + 60_000;
    this.publish(false);
  }
}

const connections = new WeakMap<Dispatch, Map<string, Batch>>();

// A closed drawer can still have outstanding requests for another computer.
// Retire them on a group change even if the user never reopens that server.
export function reconcileReports(
  dispatch: Dispatch,
  groupOf: (node: string) => string | undefined,
) {
  const servers = connections.get(dispatch);
  if (!servers) return;
  for (const [node, batch] of servers) {
    if (batch.group === groupOf(node)) continue;
    servers.delete(node);
    batch.retire();
  }
}

export function reportsFor(
  dispatch: Dispatch,
  node: string,
  ids: string,
  revision?: number,
  group = "",
) {
  const key = JSON.stringify([group, revision, ids]);
  let servers = connections.get(dispatch);
  if (!servers) {
    servers = new Map();
    connections.set(dispatch, servers);
  }
  const cached = servers.get(node);
  if (cached?.key === key) return cached;
  cached?.retire();
  const batch = new Batch(
    key,
    group,
    dispatch,
    node,
    ids ? ids.split(",") : [],
  );
  servers.set(node, batch);
  return batch;
}
