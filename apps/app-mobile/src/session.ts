import type {
  PageMessage,
  Reply,
  ShellMessage,
} from "@inf.codes/mobile-bridge";
import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { Action, Json, NetworkView } from "@inf.codes/plugin-sdk/state";

export interface BrowserPreview {
  uri: string;
  key: string;
  url: string;
  offline: boolean;
}

function sharedUrl(view: NetworkView, target: string, grant: string) {
  const node = view.nodes[target];
  const browser = node?.snapshot?.plugins.browser;
  if (!node?.online || !isObject(browser) || browser.proxyVersion !== 1) return;
  const share = browser.share;
  if (isObject(share) && share.id === grant && typeof share.url === "string")
    return share.url;
}

export interface DeviceNotifications {
  update(view: NetworkView): void;
  command(target: string, payload: Json): Promise<Json>;
}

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
  notifications?: DeviceNotifications;
  showBrowser?: (preview: BrowserPreview | null) => void;
  private browser?: { target: string; grant: string; page: BrowserPreview };
  private opening = false;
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
    this.notifications?.update(this.view);
  }

  open(nodeId: string, chatId: string) {
    if (!this.receiver || !this.view.nodes[nodeId]?.online) return false;
    this.receiver({ type: "notification", nodeId, chatId });
    return true;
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
    this.closeBrowser();
    this.id = undefined;
    this.view = offline(this.view);
    this.notifications?.update(this.view);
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
        this.checkBrowser();
        this.receiver?.({ type: "view", view: this.view });
        this.notifications?.update(this.view);
      }
    } catch {
      if (this.id === session) {
        this.stop();
        this.onError();
      }
    }
  }

  private checkBrowser() {
    if (!this.browser) return;
    const { target, grant, page } = this.browser;
    const node = this.view.nodes[target];
    if (
      !node ||
      (node.online && sharedUrl(this.view, target, grant) !== page.url)
    ) {
      this.closeBrowser();
    } else if (node.online === page.offline) {
      this.browser.page = { ...page, offline: !node.online };
      this.showBrowser?.(this.browser.page);
    }
  }

  closeBrowser() {
    if (!this.browser) return;
    const { key } = this.browser.page;
    this.browser = undefined;
    this.showBrowser?.(null);
    this.closeListener(this.id, key);
  }

  private closeListener(session: number | undefined, key: string) {
    if (session === undefined) return;
    void this.relay
      .exchange(JSON.stringify({ op: "closeBrowser", session, key }))
      .catch(() => undefined);
  }

  // Only the native shell receives credentials. The workspace gets an
  // ordinary action result and cannot supply a URL or select a local port.
  private async openBrowser(
    target: string,
    grant: Json | undefined,
  ): Promise<Reply> {
    const session = this.id;
    if (
      !this.showBrowser ||
      session === undefined ||
      typeof grant !== "string" ||
      !sharedUrl(this.view, target, grant)
    )
      return { Err: "unavailable" };
    if (this.opening || this.browser) return { Err: "busy" };
    this.opening = true;
    try {
      const result: Reply = JSON.parse(
        await this.relay.exchange(
          JSON.stringify({ op: "openBrowser", session, target, grant }),
        ),
      );
      if ("Err" in result) return result;
      const value = result.Ok;
      if (!isObject(value) || typeof value.key !== "string")
        return { Err: "unavailable" };
      const { uri, url, key } = value;
      if (
        session !== this.id ||
        !this.showBrowser ||
        typeof url !== "string" ||
        sharedUrl(this.view, target, grant) !== url ||
        typeof uri !== "string" ||
        !/^http:\/\/(?:127\.0\.0\.1|p[a-f0-9]{32}\.localhost):\d{1,5}\/\.inf-preview\/start$/.test(
          uri,
        ) ||
        !/^[a-f0-9]{64}$/.test(key)
      ) {
        this.closeListener(session, key);
        return { Err: "offline" };
      }
      this.browser = { target, grant, page: { uri, key, url, offline: false } };
      this.showBrowser(this.browser.page);
      return { Ok: null };
    } catch {
      return { Err: "unavailable" };
    } finally {
      this.opening = false;
    }
  }

  async request(target: string, action: Action): Promise<Reply> {
    const session = this.id;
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
    return result;
  }

  async dispatch({
    id,
    target,
    action,
  }: Extract<PageMessage, { type: "dispatch" }>) {
    const receive = this.receiver;
    let result: Reply;
    if (action.plugin === "browser") {
      result =
        action.action === "preview"
          ? await this.openBrowser(target, action.payload)
          : { Err: "forbidden" };
    } else if (
      action.plugin === "push-notifications" &&
      action.action === "device"
    ) {
      const session = this.id;
      if (!this.notifications || session === undefined)
        result = { Err: "offline" };
      else {
        try {
          const value = await this.notifications.command(
            target,
            action.payload ?? null,
          );
          result =
            session === this.id ? { Ok: value } : { Err: "outcome_unknown" };
        } catch (reason) {
          // Neither provider errors nor registration tokens belong in the WebView.
          result = {
            Err:
              reason === "outcome_unknown" ||
              (reason instanceof Error && reason.message === "outcome_unknown")
                ? "outcome_unknown"
                : "unavailable",
          };
        }
      }
    } else result = await this.request(target, action);
    // A replacement document may already use the same request ID.
    if (receive === this.receiver) receive?.({ type: "response", id, result });
  }
}
