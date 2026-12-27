import { expect, mock, test } from "bun:test";
import type { Reply } from "@inf.codes/mobile-bridge";
import type { Action, Json, NetworkView } from "@inf.codes/plugin-sdk/state";
import {
  backgroundData,
  type NotificationData,
  notificationData,
  sameNotice,
} from "../src/notification-data";
import { type Driver, PhoneNotifications } from "../src/notifications";

const plugin = "push-notifications";
const data: NotificationData = {
  id: "a".repeat(32),
  type: "inf.codes.notification",
  nodeId: "mac",
  chatId: "same",
  subscriptionId: "b".repeat(32),
};

function view(
  enabled = true,
  events: Json[] = [],
  archived = false,
): NetworkView {
  const snapshot = {
    revision: 1,
    plugins: {
      plugins: {
        [plugin]: { status: enabled ? "enabled" : "disabled", digest: null },
      },
      chats: [{ id: "same", archived }],
      [plugin]: {
        settings: {
          mobileEnabled: true,
          desktopEnabled: true,
          webEnabled: true,
          activeDeviceFirst: false,
          defaultLevel: "all",
          childLevel: "input-only",
        },
        levels: {},
        events,
      },
    },
  };
  return {
    local: null,
    phoneId: "phone",
    nodes: {
      mac: { online: true, snapshot },
      office: { online: true, snapshot },
    },
  };
}

type Receipt = Awaited<ReturnType<Driver["load"]>>;
const offline = { local: null, nodes: {} };
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

function setup(remote = true) {
  const stored = new Map<string, Receipt>();
  const server = new Map<string, string>();
  let permitted = true;
  let ready = true;
  const driver: Driver = {
    remote,
    platform: "ios",
    load: async (nodeId) => stored.get(nodeId),
    save: async (nodeId, value) => {
      stored.set(nodeId, value);
    },
    permission: mock(async () =>
      permitted ? ("granted" as const) : ("denied" as const),
    ),
    token: mock(async () => "private-value"),
    settings: mock(async () => {}),
    randomId: () => data.subscriptionId,
    display: mock(async () => {}),
    prune: mock(async () => {}),
  };
  const open = mock((_nodeId: string, _chatId: string) => ready);
  const request = mock(
    async (nodeId: string, action: Action): Promise<Reply> => {
      if (action.action === "subscribe")
        server.set(nodeId, data.subscriptionId);
      if (action.action === "unsubscribe") server.delete(nodeId);
      return {
        Ok: server.has(nodeId) ? { id: server.get(nodeId) as string } : null,
      };
    },
  );
  const phone = new PhoneNotifications({ request, open }, driver, "ru");
  return {
    stored,
    server,
    phone,
    driver,
    open,
    request,
    deny: () => {
      permitted = false;
    },
    ready: (v: boolean) => {
      ready = v;
    },
    act: (operation: string, id: string | null = null) =>
      phone.command("mac", { operation, id }),
  };
}

test("no token on connection, on a server claim or when the OS denies permission", async () => {
  const { phone, request, driver, act, server, deny } = setup();
  server.set("mac", data.subscriptionId);
  phone.update(view());
  await flush();
  expect(request).not.toHaveBeenCalled();
  expect(driver.permission).not.toHaveBeenCalled();
  expect(await act("status")).toEqual({
    permission: "granted",
    enabled: false,
    localOnly: false,
  });
  deny();
  expect(await act("enable")).toEqual({
    permission: "denied",
    enabled: false,
    localOnly: false,
  });
  expect(driver.token).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

test("registration is private, scoped to one owner and refreshed conditionally on rotation", async () => {
  const { phone, request, driver, act, stored, server } = setup();
  phone.update(view());
  const enabled = await act("enable");
  expect(enabled).toEqual({
    permission: "granted",
    enabled: true,
    localOnly: false,
  });
  expect(stored.get("mac")).toEqual({ id: data.subscriptionId, remote: true });
  expect(stored.has("office")).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("mac", {
    plugin,
    action: "subscribe",
    payload: { locale: "ru", platform: "ios", token: "private-value" },
  });
  const next = { type: "ios" as const, data: "rotation" };
  phone.renew(next);
  await flush();
  expect(driver.token).toHaveBeenCalledWith(next);
  expect(request.mock.calls.at(-1)?.[1].payload).toMatchObject({
    subscriptionId: data.subscriptionId,
  });
  phone.language("en");
  await flush();
  expect(request.mock.calls.at(-1)?.[1].payload).toMatchObject({
    locale: "en",
  });
  server.delete("mac");
  phone.update(offline);
  phone.update(view());
  await flush();
  expect(stored.get("mac")).toBeUndefined();
  expect(request.mock.calls.at(-1)?.[1].action).toBe("subscription");
  expect(driver.token).toHaveBeenCalledTimes(3);
  expect(await phone.accepts(data)).toBe(false);
});

test("an interrupted token request cannot register on a replacement session", async () => {
  const { phone, request, driver, act } = setup();
  const token = Promise.withResolvers<string>();
  driver.token = () => token.promise;
  phone.update(view());
  const enable = act("enable");
  await flush();
  phone.update(offline);
  phone.update(view());
  token.resolve("private");
  await expect(enable).rejects.toThrow("offline");
  expect(request).not.toHaveBeenCalled();
});

test("upgrading a local build still requires explicit consent for remote delivery", async () => {
  const { stored, driver, request, act, phone } = setup();
  stored.set("mac", { id: data.subscriptionId, remote: false });
  phone.update(view());
  expect(await act("status")).toMatchObject({
    localOnly: true,
    canUpgrade: true,
  });
  expect(driver.token).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  expect(await act("enable")).toMatchObject({ localOnly: false });
  expect(driver.token).toHaveBeenCalledTimes(1);
  expect(await act("present", data.id)).toBe(false);
  expect(driver.display).not.toHaveBeenCalled();
});

test("a failed local save undoes only the just-created remote subscription", async () => {
  const { driver, server, act, phone, request } = setup();
  driver.save = async () => {
    throw Error("keychain");
  };
  phone.update(view());
  await expect(act("enable")).rejects.toThrow("keychain");
  expect(server.size).toBe(0);
  expect(request.mock.calls.at(-1)).toEqual([
    "mac",
    { plugin, action: "unsubscribe", payload: { id: data.subscriptionId } },
  ]);
});

test("forgetting clears local receipts even if the group is offline", async () => {
  const { phone, stored, request, driver } = setup();
  stored.set("mac", { id: data.subscriptionId, remote: true });
  stored.set("other", { id: data.subscriptionId, remote: true });
  phone.update({
    local: null,
    nodes: { mac: { online: false, snapshot: null } },
  });
  await phone.forget(["other"]);
  expect(stored.get("mac")).toBeUndefined();
  expect(stored.get("other")).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
  expect(driver.prune).toHaveBeenCalledTimes(2);
});

test("cold-start taps wait for the owner and the page, reject stale or archived destinations", async () => {
  const { phone, open, stored, ready } = setup(false);
  stored.set("mac", { id: data.subscriptionId, remote: false });
  phone.receive(data);
  expect(open).not.toHaveBeenCalled();
  ready(false);
  phone.update(view());
  await flush();
  expect(open).toHaveBeenCalledWith("mac", "same");
  ready(true);
  phone.update(view());
  await flush();
  expect(open).toHaveBeenCalledTimes(2);
  phone.update(view());
  phone.receive({ ...data, nodeId: "office" });
  await flush();
  phone.receive({ ...data, subscriptionId: "c".repeat(32) });
  await flush();
  phone.update(view(true, [], true));
  phone.receive(data);
  await flush();
  expect(open).toHaveBeenCalledTimes(2);
});

test("local builds only display real events from the current snapshot and specific local tests", async () => {
  const { phone, driver, act, request } = setup(false);
  phone.update(view());
  expect(await act("enable")).toEqual({
    localOnly: true,
    permission: "granted",
    enabled: true,
  });
  expect(await act("present", data.id)).toBe(false);
  const notice = {
    id: data.id,
    kind: "question",
    chatId: "same",
    channels: ["mobile"],
  };
  phone.update(view(true, [notice]));
  expect(await act("present", data.id)).toBe(true);
  expect(driver.display).toHaveBeenCalledWith(data, notice, "ru");
  expect(await act("test")).toBe(true);
  expect(request).not.toHaveBeenCalled();
  phone.update(view());
  await flush();
  expect(driver.prune).toHaveBeenCalledWith("mac", data.subscriptionId, []);
  await act("disable");
  expect(await act("test")).toBe(false);
  expect(driver.token).not.toHaveBeenCalled();
  phone.update(view(false));
  await expect(act("enable")).rejects.toThrow();
});

test("denied permissions, disable and forget all detach without re-subscribing", async () => {
  for (const reason of ["permission", "disable", "forget"]) {
    const { phone, server, stored, act, deny } = setup();
    phone.update(view());
    await act("enable");
    if (reason === "permission") {
      deny();
      phone.renew();
      await flush();
    } else if (reason === "disable") await act("disable");
    else await phone.forget();
    expect(server.has("mac")).toBe(false);
    expect(stored.get("mac")).toBeUndefined();
    phone.update(offline);
    phone.update(view());
    await flush();
    expect(server.has("mac")).toBe(false);
  }
});

test("background payloads only dismiss the exact event, owner and enrollment", () => {
  const dismiss = { ...data, type: "inf.codes.dismiss" as const };
  expect(backgroundData({ dataString: JSON.stringify(dismiss) })).toEqual(
    dismiss,
  );
  expect(backgroundData({ body: dismiss })).toEqual(dismiss);
  expect(backgroundData({ dataString: "{" })).toBeUndefined();
  expect(sameNotice(dismiss, data)).toBe(true);
  for (const key of ["nodeId", "chatId", "id", "subscriptionId"])
    expect(sameNotice(dismiss, { ...data, [key]: "other" })).toBe(false);
  for (const invalid of [
    { nodeId: "../other" },
    { id: null },
    { subscriptionId: null },
    { chatId: [] },
    { type: "url" },
  ])
    expect(notificationData({ ...data, ...invalid })).toBeUndefined();
});
