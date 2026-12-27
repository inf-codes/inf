import type {
  PageMessage,
  Reply,
  ShellMessage,
} from "@inf.codes/mobile-bridge";
import type { NetworkView } from "@inf.codes/plugin-sdk/state";

export interface Relay {
  control(request: string): string;
  exchange(request: string): Promise<string>;
}

function control(relay: Relay, message: object) {
  const result: Reply = JSON.parse(relay.control(JSON.stringify(message)));
  if ("Err" in result) throw new Error(result.Err);
  return result.Ok;
}

export function preview(relay: Relay, link: string) {
  const peers = control(relay, { op: "preview", link });
  if (
    !Array.isArray(peers) ||
    !peers.length ||
    !peers.every((id) => typeof id === "string")
  ) {
    throw new Error("invalid_payload");
  }
  return peers as string[];
}

function offline(view: NetworkView): NetworkView {
  return {
    local: null,
    phoneId: view.phoneId,
    nodes: Object.fromEntries(
      Object.entries(view.nodes).map(([id, node]) => [
        id,
        { ...node, online: false },
      ]),
    ),
  };
}

export class Client {
  private id?: number;
  private view: NetworkView = { local: null, nodes: {} };
  private receiver?: (message: ShellMessage) => void;

  constructor(
    private relay: Relay,
    private onError: () => void,
  ) {}

  subscribe(receive: (message: ShellMessage) => void) {
    this.receiver = receive;
    receive({ type: "view", view: this.view });
  }

  start(link: string) {
    if (this.id !== undefined) return;
    const session = control(this.relay, { op: "open", link });
    if (typeof session !== "number") throw new Error("offline");
    this.id = session;
    void this.read(session);
  }

  stop() {
    const session = this.id;
    if (session === undefined) return;
    this.id = undefined;
    this.view = offline(this.view);
    this.receiver?.({ type: "view", view: this.view });
    control(this.relay, { op: "close", session });
  }

  private async read(session: number) {
    try {
      while (this.id === session) {
        const response: Reply = JSON.parse(
          await this.relay.exchange(JSON.stringify({ op: "next", session })),
        );
        if (this.id !== session) return;
        if ("Err" in response) throw new Error(response.Err);
        const fresh = response.Ok as unknown as NetworkView;
        // A foreground reconnect begins with a fresh empty view. Keep the
        // previous state read-only until the host sends its next snapshot.
        const previous =
          fresh.phoneId === this.view.phoneId ? this.view.nodes : {};
        const nodes = Object.fromEntries(
          Object.entries(fresh.nodes).map(([id, node]) => [
            id,
            {
              ...node,
              snapshot: node.snapshot ?? previous[id]?.snapshot ?? null,
            },
          ]),
        );
        this.view = { local: null, phoneId: fresh.phoneId, nodes };
        this.receiver?.({ type: "view", view: this.view });
      }
    } catch {
      if (this.id === session) {
        this.stop();
        this.onError();
      }
    }
  }

  async dispatch({
    id,
    target,
    action,
  }: Extract<PageMessage, { type: "dispatch" }>) {
    const session = this.id;
    const receive = this.receiver;
    let result: Reply = { Err: "offline" };
    if (session !== undefined) {
      try {
        result = JSON.parse(
          await this.relay.exchange(
            JSON.stringify({ op: "dispatch", session, target, action }),
          ),
        );
      } catch {
        result = { Err: "outcome_unknown" };
      }
      if (session !== this.id) result = { Err: "outcome_unknown" };
    }
    // A replacement document may already use the same request ID.
    if (receive === this.receiver) receive?.({ type: "response", id, result });
  }
}
