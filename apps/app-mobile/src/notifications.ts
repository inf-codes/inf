import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { Json, NetworkView } from "@inf.codes/plugin-sdk/state";
import type { DevicePushToken } from "expo-notifications";
import {
  canOpen,
  type Notice,
  pluginId,
} from "../../../plugins/push-notifications/model";
import {
  type Locale,
  type NotificationData,
  owner,
  registration,
} from "./notification-data";
import type { Client, DeviceNotifications } from "./session";

type Permission = "default" | "denied" | "granted";
type Registration = ReturnType<typeof registration>;
type Owner = NonNullable<ReturnType<typeof owner>>;

export interface Driver {
  remote: boolean;
  platform: "ios" | "android";
  load(nodeId: string): Promise<Registration>;
  save(nodeId: string, value: Registration): Promise<void>;
  permission(request: boolean, locale: Locale): Promise<Permission>;
  token(nativeToken?: DevicePushToken): Promise<string>;
  randomId(): string;
  settings(): Promise<void>;
  display(data: NotificationData, event: Notice, locale: Locale): Promise<void>;
  prune(nodeId: string, subscriptionId: string, ids: string[]): Promise<void>;
}

export class PhoneNotifications implements DeviceNotifications {
  private nodes = new Map<string, Owner>();
  private pending?: NotificationData;
  private active = new Map<string, symbol>();
  private seen = new Set<string>();
  private opening = false;
  private changing = new Set<string>();
  private retiring = false;

  constructor(
    private client: Pick<Client, "request" | "open">,
    private driver: Driver,
    private locale: Locale,
  ) {}

  update(view: NetworkView) {
    if (this.retiring) return;
    const next = new Map<string, Owner>();
    for (const [nodeId, node] of Object.entries(view.nodes)) {
      this.seen.add(nodeId);
      if (!node.online || !node.snapshot) continue;
      const snapshot = owner(node.snapshot.plugins);
      if (snapshot) next.set(nodeId, snapshot);
    }
    const previous = this.nodes;
    this.nodes = next;
    for (const nodeId of previous.keys()) {
      if (!next.has(nodeId)) this.active.delete(nodeId);
    }
    for (const [nodeId, state] of next) {
      const old = previous.get(nodeId);
      if (!old) {
        this.active.set(nodeId, Symbol());
        void this.refresh(nodeId).catch(() => undefined);
      }
      if (
        !old ||
        old.events.some(
          (event) => !state.events.some((row) => row.id === event.id),
        )
      ) {
        void this.prune(nodeId).catch(() => undefined);
      }
    }
    this.navigate();
  }

  private async prune(nodeId: string) {
    const saved = await this.driver.load(nodeId);
    const snapshot = this.nodes.get(nodeId);
    if (!saved || !snapshot) return;
    await this.driver.prune(
      nodeId,
      saved.id,
      snapshot.events.map((row) => row.id),
    );
  }

  receive(data: NotificationData) {
    if (data.type !== "inf.codes.notification" || !data.chatId || this.retiring)
      return;
    this.pending = data;
    this.navigate();
  }

  private navigate() {
    const data = this.pending;
    if (!data || this.opening || !this.nodes.has(data.nodeId)) return;
    this.opening = true;
    const { nodeId, subscriptionId, chatId } = data;
    void this.saved(nodeId)
      .then((saved) => {
        if (this.pending !== data || !this.nodes.has(nodeId)) return;
        if (
          saved?.id !== subscriptionId ||
          !chatId ||
          !canOpen(this.nodes.get(nodeId)?.chats, chatId) ||
          this.client.open(nodeId, chatId)
        )
          this.pending = undefined;
      })
      .catch(() => undefined)
      .finally(() => {
        this.opening = false;
        if (this.pending !== data) this.navigate();
      });
  }

  async accepts(data: NotificationData) {
    const saved = await this.driver.load(data.nodeId);
    return (
      !this.retiring &&
      saved?.id === data.subscriptionId &&
      this.nodes.get(data.nodeId)?.config.mobileEnabled === true
    );
  }

  language(locale: Locale) {
    if (this.locale === locale) return;
    this.locale = locale;
    this.renew();
  }

  renew(nativeToken?: DevicePushToken) {
    for (const nodeId of this.nodes.keys())
      void this.refresh(nodeId, nativeToken).catch(() => undefined);
  }

  private async call(nodeId: string, action: string, payload: Json = null) {
    const reply = await this.client.request(nodeId, {
      plugin: pluginId,
      action,
      payload,
    });
    if ("Err" in reply) throw reply.Err;
    return reply.Ok;
  }

  // A server-side subscription alone is insufficient consent to share a new
  // token. The matching local receipt is scoped to the current pairing.
  private async saved(nodeId: string) {
    const value = await this.driver.load(nodeId);
    if (!value?.remote) return value;
    const response = await this.call(nodeId, "subscription");
    if (isObject(response) && response.id === value.id) return value;
    if (
      !this.changing.has(nodeId) &&
      (await this.driver.load(nodeId))?.id === value.id
    )
      await this.driver.save(nodeId, undefined);
    return undefined;
  }

  private async register(
    nodeId: string,
    session: symbol,
    previous?: string,
    nativeToken?: DevicePushToken,
  ) {
    const token = await this.driver.token(nativeToken);
    if (
      this.active.get(nodeId) !== session ||
      this.retiring ||
      !this.nodes.get(nodeId)?.config.mobileEnabled
    )
      throw Error("offline");
    const result = await this.call(nodeId, "subscribe", {
      platform: this.driver.platform,
      token,
      locale: this.locale,
      ...(previous && { subscriptionId: previous }),
    });
    const saved = registration(
      isObject(result) && { id: result.id, remote: true },
    );
    if (!saved || (previous && previous !== saved.id))
      throw Error("outcome_unknown");
    return saved;
  }

  private async refresh(nodeId: string, nativeToken?: DevicePushToken) {
    const session = this.active.get(nodeId);
    if (!session || this.changing.has(nodeId)) return;
    const value = await this.saved(nodeId);
    if (
      !value?.remote ||
      this.changing.has(nodeId) ||
      this.active.get(nodeId) !== session
    )
      return;
    const permission = await this.driver.permission(false, this.locale);
    if (this.active.get(nodeId) !== session || this.changing.has(nodeId))
      return;
    if (permission === "denied") {
      await this.call(nodeId, "unsubscribe", { id: value.id });
      await this.driver.save(nodeId, undefined);
    } else if (
      permission === "granted" &&
      this.driver.remote &&
      this.nodes.get(nodeId)?.config.mobileEnabled
    ) {
      await this.register(nodeId, session, value.id, nativeToken);
    }
  }

  async command(nodeId: string, payload: Json): Promise<Json> {
    const session = this.active.get(nodeId);
    if (!session || !isObject(payload) || this.retiring)
      throw Error("unavailable");
    const { operation, id } = payload;
    if (
      operation === "present" ||
      operation === "test" ||
      operation === "dismiss"
    ) {
      const saved = await this.driver.load(nodeId);
      if (!saved || saved.remote || this.active.get(nodeId) !== session)
        return false;
      if (operation === "dismiss" && typeof id === "string") {
        await this.prune(nodeId);
        return true;
      }
      if (
        (await this.driver.permission(false, this.locale)) !== "granted" ||
        this.active.get(nodeId) !== session
      )
        return false;
      const state = this.nodes.get(nodeId);
      if (!state?.config.mobileEnabled) return false;
      const event: Notice | undefined =
        operation === "test"
          ? {
              id: this.driver.randomId(),
              kind: "test",
              chatId: null,
              channels: ["mobile"],
            }
          : state.events.find(
              (row) =>
                row.id === id &&
                row.kind !== "test" &&
                row.channels.includes("mobile"),
            );
      if (!event) return false;
      await this.driver.display(
        {
          type: "inf.codes.notification",
          id: event.id,
          chatId: event.chatId,
          nodeId,
          subscriptionId: saved.id,
        },
        event,
        this.locale,
      );
      return true;
    }
    if (
      typeof operation !== "string" ||
      !["enable", "disable", "status", "settings"].includes(operation)
    )
      throw Error("invalid_payload");
    const write = operation === "enable" || operation === "disable";
    if (write && this.changing.has(nodeId)) throw Error("busy");
    if (write) this.changing.add(nodeId);
    try {
      if (operation === "settings") await this.driver.settings();
      if (
        operation === "enable" &&
        !this.nodes.get(nodeId)?.config.mobileEnabled
      )
        throw Error("unavailable");
      const permission = await this.driver.permission(
        operation === "enable",
        this.locale,
      );
      if (this.active.get(nodeId) !== session) throw Error("offline");
      let saved = await this.saved(nodeId);
      if (this.active.get(nodeId) !== session) throw Error("offline");
      if (operation === "enable" && permission === "granted") {
        const previous = saved?.remote ? saved.id : undefined;
        saved = this.driver.remote
          ? await this.register(nodeId, session, previous)
          : { id: this.driver.randomId(), remote: false };
        try {
          if (this.retiring) throw Error("offline");
          await this.driver.save(nodeId, saved);
          if (this.retiring) {
            await this.driver.save(nodeId, undefined);
            throw Error("offline");
          }
        } catch (reason) {
          // A new enrollment must be manageable from this phone. If the
          // receipt cannot be kept, undo only this newly created subscription.
          if (saved.remote && !previous) {
            await this.call(nodeId, "unsubscribe", { id: saved.id }).catch(
              () => {
                throw Error("outcome_unknown");
              },
            );
          }
          throw reason;
        }
      } else if (operation === "disable") {
        if (saved?.remote)
          await this.call(nodeId, "unsubscribe", { id: saved.id });
        if (saved)
          await this.driver.prune(nodeId, saved.id, []).catch(() => undefined);
        saved = undefined;
        await this.driver.save(nodeId, saved);
      }
      return {
        enabled: !!saved,
        permission,
        localOnly: saved ? !saved.remote : !this.driver.remote,
        ...(saved &&
          !saved.remote &&
          this.driver.remote && { canUpgrade: true }),
      };
    } finally {
      if (write) this.changing.delete(nodeId);
    }
  }

  async forget(peers: string[] = []) {
    this.retiring = true;
    this.pending = undefined;
    this.active.clear();
    await Promise.allSettled(
      Array.from(new Set([...this.seen, ...peers]), async (nodeId) => {
        const saved = await this.driver.load(nodeId);
        if (!saved) return;
        await this.driver.save(nodeId, undefined);
        await this.driver.prune(nodeId, saved.id, []).catch(() => undefined);
        if (saved.remote && this.nodes.has(nodeId))
          await this.call(nodeId, "unsubscribe", { id: saved.id });
      }),
    );
  }
}
