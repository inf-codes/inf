import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  clientSession,
  delivery,
  destination,
  handoff,
  type Local,
  permission,
  platform,
  remember,
  takeHandoff,
  validTarget,
} from "../client";
import { bodies, type Notice, type Target } from "../model";

const globals = [
  "window",
  "navigator",
  "Notification",
  "localStorage",
  "sessionStorage",
] as const;
const originals = globals.map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);
const granted = { permission: "granted", native: false } as const;
const row: Notice = {
  id: "a".repeat(32),
  chatId: "chat",
  nodeId: "node",
  kind: "input",
};
const hidden = () => undefined;
let shown: FakeNotification[];
let focused: number;
let requested: number;
let store: Map<string, string>;
let bridge: { name: string; params: Record<string, unknown> }[];
let opened: Target[];
const local: Local = async <T>(
  name: string,
  params: Record<string, unknown>,
) => {
  bridge.push({ name, params });
  return { permission: "granted", token: "ExpoPushToken[secret]" } as T;
};
function setGlobal(key: string, value: unknown) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value,
  });
}
class FakeNotification {
  static permission: NotificationPermission = "granted";
  static async requestPermission() {
    requested++;
    return FakeNotification.permission;
  }
  onclick?: () => void;
  onclose?: () => void;
  closed = false;
  constructor(
    public title: string,
    public options: NotificationOptions,
  ) {
    shown.push(this);
  }
  close() {
    this.closed = true;
    this.onclose?.();
  }
}
beforeEach(() => {
  focused = 0;
  shown = [];
  opened = [];
  bridge = [];
  requested = 0;
  store = new Map();
  let lock = Promise.resolve(false);
  setGlobal("window", {
    isSecureContext: true,
    focus: () => {
      focused++;
    },
  });
  setGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  setGlobal("navigator", {
    locks: {
      request: (_key: string, run: () => Promise<boolean>) => {
        lock = lock.then(run);
        return lock;
      },
    },
  });
  setGlobal("Notification", FakeNotification);
});
afterEach(() => {
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("permissions are checked silently, requested only on demand and never fall back to web on mobile", async () => {
  expect(platform()).toBe("web");
  expect(await permission(local, "web")).toEqual(granted);
  expect(requested).toBe(0);
  await permission(local, "web", true);
  expect(requested).toBe(1);
  setGlobal("window", {
    ReactNativeWebView: {},
    __TAURI__: {},
    isSecureContext: true,
  });
  expect(platform()).toBe("mobile");
  expect(await permission(local, "mobile", true)).toEqual({
    permission: "granted",
    native: true,
    token: "ExpoPushToken[secret]",
  });
  expect(bridge[0]).toEqual({ name: "notifications.request", params: {} });
  const unavailable: Local = async () => {
    throw Error("Unavailable");
  };
  expect((await permission(unavailable, "mobile")).permission).toBe(
    "unavailable",
  );
  expect(await permission(unavailable, "desktop")).toEqual(granted);
  expect(
    await delivery("mobile", "node", local, () => {}).display(
      row,
      granted,
      hidden,
    ),
  ).toBe(false);
  expect(shown).toHaveLength(0);
  setGlobal("window", { isSecureContext: false });
  expect((await permission(local, "web", true)).permission).toBe("unavailable");
  expect(requested).toBe(1);
});

test("same-origin tabs make one claim and clicks focus Inf and navigate to the correct chat", async () => {
  const make = () =>
    delivery("web", "node", local, (target) => opened.push(target));
  const a = make(),
    b = make();
  expect(
    await Promise.all([
      a.display(row, granted, hidden),
      b.display(row, granted, hidden),
    ]),
  ).toEqual([true, false]);
  expect(await make().display(row, granted, hidden)).toBe(false);
  expect(shown).toHaveLength(1);
  expect(shown[0].title).toBe("inf.codes");
  expect(shown[0].options.body).toBe(bodies.input);
  expect(shown[0].options.tag).toContain("node:chat");
  shown[0].onclick?.();
  expect(focused).toBe(1);
  expect(opened).toEqual([row]);
  expect(shown[0].closed).toBe(true);
  expect(bridge).toHaveLength(0);
  a.dispose();
  b.dispose();
});

test("native desktop payload contains only the routing fields and fixed text", async () => {
  setGlobal("window", { __TAURI__: {} });
  expect(platform()).toBe("desktop");
  const info = await permission(local, "desktop");
  const desk = delivery("desktop", "node", local, (target) =>
    opened.push(target),
  );
  const injected = {
    ...row,
    kind: "error" as const,
    title: "secret",
    body: "command",
    error: "trace",
  };
  expect(await desk.display(injected, info, hidden)).toBe(true);
  expect(bridge[1]).toEqual({
    name: "notifications.show",
    params: {
      id: row.id,
      nodeId: row.nodeId,
      chatId: row.chatId,
      title: "inf.codes",
      body: bodies.error,
    },
  });
  await desk.dismiss("chat", info);
  expect(bridge[2]).toEqual({
    name: "notifications.dismiss",
    params: { nodeId: "node", chatId: "chat" },
  });
  expect(shown).toHaveLength(0);
  expect(JSON.stringify([...store])).not.toContain("secret");
});

test("focus, a different node, denial and disposal prevent display and stale clicks", async () => {
  const web = delivery("web", "node", local, (target) => opened.push(target));
  expect(await web.display(row, granted, () => row.chatId)).toBe(false);
  expect(await web.display({ ...row, nodeId: "other" }, granted, hidden)).toBe(
    false,
  );
  expect(
    await web.display(row, { ...granted, permission: "denied" }, hidden),
  ).toBe(false);
  expect(shown).toHaveLength(0);
  expect(await web.display(row, granted, hidden)).toBe(true);
  await web.dismiss("other", granted);
  expect(shown[0].closed).toBe(false);
  await web.dismiss(row.chatId, granted);
  expect(shown[0].closed).toBe(true);
  await web.display({ ...row, id: "b".repeat(32) }, granted, hidden);
  web.dispose();
  shown[1].onclick?.();
  expect(shown[1].closed).toBe(true);
  expect(opened).toEqual([]);
  expect(
    await web.display({ ...row, id: "c".repeat(32) }, granted, hidden),
  ).toBe(false);
});

test("a click survives a view remount only once on the selected destination", () => {
  setGlobal("sessionStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
  handoff("laptop", row);
  expect(takeHandoff("laptop", row.nodeId)).toEqual({
    id: row.id,
    nodeId: row.nodeId,
    chatId: row.chatId,
  });
  expect(takeHandoff("laptop", row.nodeId)).toBeUndefined();
  handoff("laptop", row);
  expect(takeHandoff("laptop", "other")).toBeUndefined();
  handoff("laptop", row);
  expect(takeHandoff(null, row.nodeId)).toBeUndefined();
  handoff("laptop", row);
  for (const [key, value] of store)
    store.set(key, JSON.stringify({ ...JSON.parse(value), expires: 0 }));
  expect(takeHandoff("laptop", row.nodeId)).toBeUndefined();
});

test("sessions use distinct clients, stable device registration and network-scoped click routing", () => {
  const one = clientSession(),
    two = clientSession();
  expect(one.client).not.toEqual(two.client);
  expect(one.device).toEqual(two.device);
  remember("net", "node", null);
  remember("net", "other", "peer");
  expect(destination("net", "node")).toBeNull();
  expect(destination("net", "other")).toBe("peer");
  expect(destination("unrelated", "other")).toBeUndefined();
  expect(validTarget(row)).toBe(true);
  expect(validTarget({ ...row, chatId: "draft:spoof" })).toBe(false);
  expect(validTarget({ ...row, nodeId: "https://example.org" })).toBe(false);
  expect(validTarget({ ...row, id: "bad" })).toBe(false);
});
