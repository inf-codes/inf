import {
  type BrowserOffer,
  browserOffer,
  localSiteUrl,
  type PageMessage,
  type Reply,
  type ShellMessage,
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

type Direct = Extract<PageMessage, { type: "openLocalSite" }>;
interface Opening {
  id: number;
  attempt: number;
  target: string;
  phone?: string;
  direct?: Direct;
  wake?: () => void;
}

function sameOwner(current: BrowserOffer | undefined, expected: BrowserOffer) {
  return (
    current?.scope === expected.scope &&
    current.revision === expected.revision &&
    current.writer === expected.writer
  );
}

function active(view: NetworkView, direct: Direct, grant: string) {
  const { target, offer } = direct;
  const browser = view.nodes[target]?.snapshot?.plugins.browser;
  return (
    sameOwner(browserOffer(view, target), offer) &&
    isObject(browser) &&
    isObject(browser.share) &&
    browser.share.direct === true &&
    browser.share.id === grant
  );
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
  private browser?: Opening & { grant: string; page: BrowserPreview };
  private opening?: Opening;
  private lastOpen = 0;
  // Unlike document IDs, this counter survives WebView replacement.
  private attempt = 0;
  private id?: number;
  private view: NetworkView = { local: null, nodes: {} };
  private receiver?: (message: ShellMessage) => void;

  constructor(
    private relay: Relay,
    private onError: () => void,
  ) {}

  subscribe(receive: (message: ShellMessage) => void) {
    this.closeBrowser();
    this.lastOpen = 0;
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
    const opening = this.opening;
    if (opening) {
      const current = browserOffer(this.view, opening.target);
      if (
        !this.view.nodes[opening.target]?.online ||
        opening.phone !== this.view.phoneId ||
        (opening.direct && !sameOwner(current, opening.direct.offer))
      ) {
        this.closeBrowser();
      } else if (
        opening.direct &&
        current?.ticket !== opening.direct.offer.ticket
      ) {
        opening.wake?.();
      }
    }
    if (!this.browser) return;
    const { target, grant, page, direct, phone } = this.browser;
    const node = this.view.nodes[target];
    if (
      !node ||
      phone !== this.view.phoneId ||
      (direct
        ? !active(this.view, direct, grant)
        : node.online && sharedUrl(this.view, target, grant) !== page.url)
    ) {
      this.closeBrowser();
    } else if (node.online === page.offline) {
      this.browser.page = { ...page, offline: !node.online };
      this.showBrowser?.(this.browser.page);
    }
  }

  closeBrowser() {
    const opening = this.opening;
    this.opening = undefined;
    if (opening && this.id !== undefined) {
      opening.wake?.();
      try {
        control(this.relay, {
          op: "cancelOpen",
          session: this.id,
          attempt: opening.attempt,
        });
      } catch {
        // The session may already be gone. Always discard any late result.
      }
    }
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

  // Only the native shell receives the listener URL and bootstrap key.
  private async openBrowser(
    id: number,
    target: string,
    shared: Json | undefined,
    direct?: Direct,
  ): Promise<Reply> {
    const session = this.id;
    if (!this.showBrowser || session === undefined)
      return { Err: "unavailable" };
    if (direct) {
      const offer = browserOffer(this.view, target);
      if (direct.id <= this.lastOpen) return { Err: "forbidden" };
      this.lastOpen = direct.id;
      if (!localSiteUrl(direct.url)) return { Err: "invalid_payload" };
      if (
        !sameOwner(offer, direct.offer) ||
        offer?.ticket !== direct.offer.ticket
      )
        return { Err: "forbidden" };
    } else if (
      typeof shared !== "string" ||
      !sharedUrl(this.view, target, shared)
    ) {
      return { Err: "unavailable" };
    }
    if (this.opening || this.browser) return { Err: "busy" };
    const attempt = ++this.attempt;
    const opening: Opening = {
      id,
      attempt,
      target,
      phone: this.view.phoneId,
      direct,
    };
    this.opening = opening;
    try {
      const result: Reply = JSON.parse(
        await this.relay.exchange(
          JSON.stringify(
            direct
              ? {
                  op: "openLocalSite",
                  attempt,
                  session,
                  target,
                  url: direct.url,
                  offer: direct.offer,
                }
              : { op: "openBrowser", attempt, session, target, grant: shared },
          ),
        ),
      );
      if ("Err" in result) return result;
      const value = result.Ok;
      if (!isObject(value) || typeof value.key !== "string")
        return { Err: "unavailable" };
      const { uri, url, key } = value;
      const grant = direct ? value.grant : shared;
      // The native read and the launch reply travel on separate promises.
      // Wait for this particular session, never a later URL or replacement.
      if (
        direct &&
        this.opening === opening &&
        browserOffer(this.view, target)?.ticket === direct.offer.ticket
      ) {
        await new Promise<void>((resolve) => {
          const timeout = setTimeout(resolve, 5000);
          opening.wake = () => {
            clearTimeout(timeout);
            resolve();
          };
        });
        opening.wake = undefined;
      }
      if (
        this.opening !== opening ||
        session !== this.id ||
        !this.showBrowser ||
        typeof grant !== "string" ||
        !/^[a-f0-9]{32}$/.test(grant) ||
        typeof url !== "string" ||
        (direct
          ? direct.url !== url || !active(this.view, direct, grant)
          : sharedUrl(this.view, target, grant) !== url) ||
        typeof uri !== "string" ||
        !/^http:\/\/(?:127\.0\.0\.1|p[a-f0-9]{32}\.localhost):\d{1,5}\/\.inf-preview\/start$/.test(
          uri,
        ) ||
        !/^[a-f0-9]{64}$/.test(key)
      ) {
        this.closeListener(session, key);
        return { Err: "offline" };
      }
      this.browser = {
        ...opening,
        grant,
        page: { uri, key, url, offline: false },
      };
      this.showBrowser(this.browser.page);
      return { Ok: null };
    } catch {
      return { Err: "unavailable" };
    } finally {
      if (this.opening === opening) this.opening = undefined;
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

  async dispatch(
    message: Extract<
      PageMessage,
      { type: "dispatch" | "openLocalSite" | "cancelLocalSite" }
    >,
  ) {
    if (message.type === "cancelLocalSite") {
      this.lastOpen = Math.max(this.lastOpen, message.id);
      if (this.opening?.id === message.id || this.browser?.id === message.id)
        this.closeBrowser();
      return;
    }
    const { target, id } = message;
    const receive = this.receiver;
    let result: Reply;
    if (message.type === "openLocalSite") {
      result = await this.openBrowser(id, target, undefined, message);
    } else if (message.action.plugin === "browser") {
      const { action } = message;
      result =
        action.action === "preview"
          ? await this.openBrowser(id, target, action.payload)
          : { Err: "forbidden" };
    } else if (
      message.action.plugin === "push-notifications" &&
      message.action.action === "device"
    ) {
      const session = this.id;
      if (!this.notifications || session === undefined)
        result = { Err: "offline" };
      else {
        try {
          const value = await this.notifications.command(
            target,
            message.action.payload ?? null,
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
    } else result = await this.request(target, message.action);
    // A replacement document may already use the same request ID.
    if (receive === this.receiver) receive?.({ type: "response", id, result });
  }
}
