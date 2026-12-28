import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import {
  appOrigin,
  type BarPlacement,
  externalWebLink,
  type PageMessage,
  readMessage,
  scriptFor,
} from "../src";
import { pageBridge } from "../src/page";

const msg: PageMessage = {
  type: "dispatch",
  id: 2,
  target: "mac",
  action: { plugin: "node", action: "ping", payload: null },
};
const raw = JSON.stringify({
  ...msg,
  channel: "instance",
  op: "open",
  link: "private",
  session: 123,
});

test("the local updater accepts only typed commands on the private page channel", () => {
  const raw = (command: unknown, extra = {}) =>
    JSON.stringify({
      type: "update",
      channel: "phone",
      command,
      ...extra,
    });
  const version = "0.1.1";
  for (const command of [
    { operation: "check" },
    { operation: "automatic", enabled: false },
    { operation: "download", version },
    { operation: "install", version },
    { operation: "settings", version },
  ] as const) {
    expect(readMessage(raw(command), appOrigin, "phone")).toEqual({
      type: "update",
      command,
    });
    expect(readMessage(raw(command), appOrigin, "other")).toBeNull();
    expect(readMessage(raw(command), "about:srcdoc", "phone")).toBeNull();
    expect(
      readMessage(raw(command, { path: "other.apk" }), appOrigin, "phone"),
    ).toBeNull();
  }
  for (const command of [
    null,
    [],
    "install",
    { operation: "check", url: "https://example.org" },
    { operation: "install", version, path: "other.apk" },
    { operation: "install", version: "../../apk" },
    { operation: "settings", version: "v0.1.1" },
    { operation: "download" },
    { operation: "automatic", enabled: 1 },
    { operation: "open", version },
  ])
    expect(readMessage(raw(command), appOrigin, "phone")).toBeNull();
});

test("native chrome accepts an opaque frame color and rejects CSS expressions", () => {
  const message: PageMessage = {
    theme: "dark",
    locale: "en",
    type: "appearance",
  };
  const parse = (frame?: unknown) =>
    readMessage(
      JSON.stringify({ ...message, frame, channel: "instance" }),
      appOrigin,
      "instance",
    );
  expect(parse()).toEqual(message);
  expect(parse("#aabbCC")).toEqual({ ...message, frame: "#aabbCC" });
  for (const bad of [
    null,
    10,
    "#fff",
    "#00000000",
    "url(https://example.org)",
    "var(--frame)",
  ])
    expect(parse(bad)).toBeNull();
});

test("Android WebMessageListener sends the origin without a trailing slash", () => {
  const origin = new URL(appOrigin).origin;
  const ready = JSON.stringify({ type: "ready", channel: "instance" });
  expect(readMessage(ready, origin, "instance")).toEqual({ type: "ready" });
  expect(readMessage(raw, origin, "instance")).toEqual(msg);
  expect(readMessage(ready, origin, "stale")).toBeNull();
  for (const url of [`${origin}.example.org`, `${origin}:8443`, `${origin}?x`])
    expect(readMessage(ready, url, "instance")).toBeNull();
});

test("only the top-level local page with the current channel can dispatch", () => {
  expect(readMessage(raw, appOrigin, "instance")).toEqual(msg);
  expect(readMessage(raw, `${appOrigin}#settings`, "instance")).toEqual(msg);
  for (const url of [
    "https://mobile.inf.invalid.example.org/",
    `${appOrigin}external`,
    "about:blank",
    "about:srcdoc",
    "file:///tmp/x",
  ]) {
    expect(readMessage(raw, url, "instance")).toBeNull();
  }
  for (const channel of ["", "stale"])
    expect(readMessage(raw, appOrigin, channel)).toBeNull();
  for (const bad of [
    "{",
    "null",
    JSON.stringify({ type: "open", channel: "instance" }),
    " ".repeat(1_100_001) + raw,
  ]) {
    expect(readMessage(bad, appOrigin, "instance")).toBeNull();
  }
  for (const fields of [
    { id: 0 },
    { id: 1.2 },
    { target: "../mac" },
    { action: [] },
    { theme: "blue", type: "appearance", locale: "en" },
  ]) {
    expect(
      readMessage(
        JSON.stringify({ ...msg, ...fields, channel: "instance" }),
        appOrigin,
        "instance",
      ),
    ).toBeNull();
  }
});

test("general browser dispatch only accepts the desktop preview grant", () => {
  const parse = (action: string, payload: unknown, origin = appOrigin) =>
    readMessage(
      JSON.stringify({
        ...msg,
        channel: "instance",
        action: { plugin: "browser", action, payload },
      }),
      origin,
      "instance",
    );
  const grant = "a".repeat(32);
  expect(parse("preview", grant)?.type).toBe("dispatch");
  expect(parse("preview", grant, "http://127.0.0.1:1234/")).toBeNull();
  for (const op of [
    "share",
    "revoke",
    "input",
    "frame",
    "open",
    "close",
    "openLocalSite",
  ])
    expect(parse(op, grant)).toBeNull();
  for (const payload of [null, { grant }, "http://localhost", "a".repeat(64)])
    expect(parse("preview", payload)).toBeNull();
});

test("only native code registers a token and a tap can only pass a destination", () => {
  for (const action of [
    "subscribe",
    "unsubscribe",
    "subscription",
    "list",
    "add",
    "remove",
  ]) {
    expect(
      readMessage(
        JSON.stringify({
          ...msg,
          channel: "instance",
          action: { plugin: "push-notifications", action },
        }),
        appOrigin,
        "instance",
      ),
    ).toBeNull();
  }
  const received: object[] = [];
  const page = pageBridge(
    () => {},
    () => {},
    (target) => received.push(target),
  );
  page.receive({ type: "notification", nodeId: "mac", chatId: "same" });
  expect(received).toEqual([{ nodeId: "mac", chatId: "same" }]);
});

test("the WebView only forwards external HTTP links without credentials", () => {
  expect(externalWebLink("https://example.test/a?b=c#d")).toBe(true);
  expect(externalWebLink("http://example.test/@name")).toBe(true);
  for (const raw of [
    "https://user:test@example.test/path",
    "https://a@b.test",
    "javascript:alert(1)",
    "data:image/png;base64,abc",
    "file:///test.png",
    "https://",
    "//example.test/path",
    appOrigin,
    `${appOrigin}#settings`,
  ])
    expect(externalWebLink(raw)).toBe(false);
});

test("the WebView receives data without evaluating plugin content", () => {
  const text = '");window.pwned=1;//</script>\u2028';
  const data = JSON.parse('{"__proto__":{"pwned":true}}');
  const message = {
    type: "response" as const,
    id: 1,
    result: { Ok: { text, data } },
  };
  const received: unknown[] = [];
  const window = { __infReceive: (x: unknown) => received.push(x) };
  runInNewContext(scriptFor(message), { window });
  expect(window).not.toHaveProperty("pwned");
  expect(JSON.stringify(received)).toBe(JSON.stringify([message]));
});

test("views, bar changes and out-of-order replies use independent channels", async () => {
  const posted: PageMessage[] = [];
  const bars: BarPlacement[] = [];
  const views: unknown[] = [];
  const page = pageBridge(
    (m) => posted.push(m),
    (p) => bars.push(p),
  );
  page.subscribe((v) => views.push(v));
  const first = page.dispatch("mac", msg.action);
  const second = page.dispatch("mac", msg.action);
  const placement: BarPlacement = {
    edge: "right",
    inset: 84,
    offset: 12,
    width: 56,
    top: 140,
    bottom: 22,
    division: 462,
    gap: 32,
  };
  page.receive({ type: "bar", placement });
  page.receive({ type: "view", view: { local: null, nodes: {} } });
  page.receive({ type: "response", id: 2, result: { Ok: "second" } });
  page.receive({ type: "response", id: 2, result: { Ok: "duplicate" } });
  page.receive({ type: "bar", placement: { edge: "none" } });
  page.receive({ type: "response", id: 1, result: { Err: "outcome_unknown" } });
  expect(await second).toBe("second");
  await expect(first).rejects.toBe("outcome_unknown");
  expect(views).toEqual([{ local: null, nodes: {} }]);
  expect(bars).toEqual([placement, { edge: "none" }]);
  expect(posted).toEqual([{ type: "ready" }, { ...msg, id: 1 }, msg]);
});

test("bridge limits pending actions and never resends after a transport failure", async () => {
  const posted: PageMessage[] = [];
  const broken = pageBridge(
    (m) => {
      posted.push(m);
      throw Error("broken");
    },
    () => {},
  );
  await expect(broken.dispatch("mac", msg.action)).rejects.toBe("offline");
  expect(posted).toHaveLength(1);
  const page = pageBridge(
    (m) => posted.push(m),
    () => {},
  );
  const requests = Array.from({ length: 32 }, () =>
    page.dispatch("mac", msg.action),
  );
  await expect(page.dispatch("mac", msg.action)).rejects.toBe("busy");
  for (let id = 1; id <= 32; id++)
    page.receive({ type: "response", id, result: { Ok: id } });
  expect(await Promise.all(requests)).toHaveLength(32);
  expect(posted).toHaveLength(33);
});

test("opening a site needs the private main-page channel and a bounded typed offer", () => {
  const offer = {
    ticket: `open:${"f".repeat(32)}`,
    scope: "a".repeat(64),
    revision: 1,
    writer: "mac",
  };
  const request: PageMessage = {
    type: "openLocalSite",
    id: 5,
    target: "mac",
    url: "http://localhost:3000/orders?x=1#item",
    offer,
  };
  const parse = (patch: object = {}, source = appOrigin) =>
    readMessage(
      JSON.stringify({ ...request, channel: "instance", ...patch }),
      source,
      "instance",
    );
  expect(parse()).toEqual(request);
  for (const source of [
    "http://127.0.0.1:3000/",
    "about:srcdoc",
    "https://mobile.inf.invalid/other",
  ])
    expect(parse({}, source)).toBeNull();
  for (const patch of [
    { channel: "other" },
    { id: 0 },
    { id: 1.5 },
    { target: "../mac" },
    { phone: "other" },
    { session: 2 },
    { key: "key" },
    { offer: null },
    { offer: { ...offer, ticket: "old" } },
    { offer: { ...offer, scope: "invalid" } },
    { offer: { ...offer, revision: -1 } },
    { offer: { ...offer, phone: "phone" } },
  ])
    expect(parse(patch)).toBeNull();
  for (const url of [
    "https://example.test/",
    "https://localhost:90000/",
    "http://127.0.0.1:0/",
    "http://localhost:3000//example.test",
    "http://guest@localhost/",
    "https://localhost/\n",
    "https://localhost/\\",
    "http://127.1/",
  ])
    expect(parse({ url })).toBeNull();
  const cancel: PageMessage = { type: "cancelLocalSite", id: 5 };
  expect(
    readMessage(
      JSON.stringify({ ...cancel, channel: "instance" }),
      appOrigin,
      "instance",
    ),
  ).toEqual(cancel);
  expect(
    readMessage(
      JSON.stringify({ ...cancel, channel: "instance", session: 3 }),
      appOrigin,
      "instance",
    ),
  ).toBeNull();
});
