import { expect, test } from "bun:test";
import type { PageMessage, ShellMessage } from "@inf.codes/mobile-bridge";
import {
  type BrowserPreview,
  Client,
  preview,
  type Relay,
} from "../src/session";

const sample = {
  local: null,
  phoneId: "mobile",
  nodes: {
    mac: {
      online: true,
      snapshot: { revision: 1, plugins: { chats: ["hello"] } },
    },
  },
};
const idle = {
  local: null,
  phoneId: sample.phoneId,
  nodes: { mac: { online: false, snapshot: null } },
};
const command: Extract<PageMessage, { type: "dispatch" }> = {
  type: "dispatch",
  id: 2,
  target: "mac",
  action: { plugin: "chats", action: "send", payload: "text" },
};

function setup() {
  const events: ShellMessage[] = [];
  const controls: string[] = [];
  const pending: {
    op: string;
    session: number;
    attempt?: number;
    reply: (result: unknown) => void;
  }[] = [];
  let session = 0;
  let errors = 0;
  const relay: Relay = {
    control(raw) {
      const { op } = JSON.parse(raw);
      controls.push(op);
      return JSON.stringify({
        Ok: op === "open" ? ++session : op === "preview" ? ["mac"] : null,
      });
    },
    exchange(raw) {
      const { op, session, attempt } = JSON.parse(raw);
      return new Promise((resolve) =>
        pending.push({
          op,
          session,
          attempt,
          reply: (result) => resolve(JSON.stringify(result)),
        }),
      );
    },
  };
  const client = new Client(relay, () => errors++);
  client.subscribe((e) => events.push(e));
  return { client, relay, events, controls, pending, errors: () => errors };
}

test("preview does not open a session and untrusted links never reach the page", () => {
  const { client, relay, events, controls } = setup();
  expect(preview(relay, "private")).toEqual(["mac"]);
  expect(controls).toEqual(["preview"]);
  for (const payload of [{ Ok: [] }, { Ok: [1] }, { Err: "invalid_payload" }]) {
    expect(() =>
      preview({ ...relay, control: () => JSON.stringify(payload) }, "private"),
    ).toThrow("invalid_payload");
  }
  client.start("private");
  client.start("private");
  client.stop();
  client.stop();
  expect(controls).toEqual(["preview", "open", "close"]);
  expect(JSON.stringify(events)).not.toContain("private");
});

test("background keeps a read-only snapshot, ignores stale readers and never replays requests", async () => {
  const { client, pending, events, errors } = setup();
  client.start("private");
  pending[0].reply({
    Ok: { ...sample, devices: { hidden: {} }, canPairPhone: true },
  });
  await Promise.resolve();
  expect(events.at(-1)).toEqual({ type: "view", view: sample });
  const sent = client.dispatch(command);
  expect(pending.map((r) => r.op)).toEqual(["next", "next", "dispatch"]);
  client.stop();
  const cached: ShellMessage = {
    type: "view",
    view: {
      local: null,
      phoneId: sample.phoneId,
      nodes: { mac: { ...sample.nodes.mac, online: false } },
    },
  };
  expect(events.at(-1)).toEqual(cached);
  await client.dispatch({ ...command, id: 3 });
  expect(events.at(-1)).toEqual({
    type: "response",
    id: 3,
    result: { Err: "offline" },
  });
  client.start("private");
  expect(pending[3].session).toBe(2);
  pending[1].reply({ Err: "offline" });
  pending[2].reply({ Ok: "late" });
  await sent;
  expect(events.at(-1)).toEqual({
    type: "response",
    id: 2,
    result: { Err: "outcome_unknown" },
  });
  pending[3].reply({ Ok: idle });
  await Promise.resolve();
  expect(events.at(-1)).toEqual(cached);
  pending[4].reply({ Ok: sample });
  await Promise.resolve();
  expect(events.at(-1)).toEqual({ type: "view", view: sample });
  expect(pending.filter((r) => r.op === "dispatch")).toHaveLength(1);
  expect(errors()).toBe(0);
  client.stop();
});

test("a replacement document receives no earlier reply and a failed native read closes its session", async () => {
  const { client, controls, pending, errors } = setup();
  client.start("private");
  const sent = client.dispatch(command);
  const replacement: ShellMessage[] = [];
  client.subscribe((m) => replacement.push(m));
  pending[1].reply({ Ok: "stale" });
  await sent;
  expect(replacement.map((m) => m.type)).toEqual(["view"]);
  pending[0].reply({ Err: "failed" });
  await Promise.resolve();
  expect(errors()).toBe(1);
  expect(controls).toEqual(["open", "close"]);
});

const grant = "a".repeat(32);
const url = "http://localhost:3000/";
const page = {
  uri: "http://127.0.0.1:1234/.inf-preview/start",
  key: "c".repeat(64),
  url,
};
const published = {
  ...sample,
  nodes: {
    mac: {
      online: true,
      snapshot: {
        revision: 1,
        plugins: { browser: { proxyVersion: 1, share: { id: grant, url } } },
      },
    },
  },
};
const launch = {
  ...command,
  action: { plugin: "browser", action: "preview", payload: grant },
};

test("a missing native preview module leaves normal actions available", async () => {
  const { client, pending, events } = setup();
  client.start("private");
  pending[0].reply({ Ok: published });
  await Promise.resolve();
  await client.dispatch(launch);
  expect(events.at(-1)).toMatchObject({ result: { Err: "unavailable" } });
  expect(pending).toHaveLength(2);
  const sent = client.dispatch(command);
  expect(pending[2].op).toBe("dispatch");
  pending[2].reply({ Ok: "delivered" });
  await sent;
  expect(events.at(-1)).toMatchObject({ result: { Ok: "delivered" } });
  client.stop();
});

test("only a matching native grant opens a preview and the workspace never receives credentials", async () => {
  const { client, pending, events } = setup();
  const shown: (BrowserPreview | null)[] = [];
  client.showBrowser = (value) => shown.push(value);
  client.start("private");
  pending[0].reply({ Ok: published });
  await Promise.resolve();
  await client.dispatch({ ...launch, target: "other" });
  await client.dispatch({
    ...launch,
    action: { ...launch.action, payload: "other" },
  });
  await client.dispatch({
    ...launch,
    action: { ...launch.action, action: "share" },
  });
  expect(pending.length).toBe(2);
  const ready = client.dispatch(launch);
  expect(pending[2].op).toBe("openBrowser");
  pending[2].reply({ Ok: page });
  await ready;
  expect(shown).toEqual([{ ...page, offline: false }]);
  expect(events.at(-1)).toEqual({
    type: "response",
    id: 2,
    result: { Ok: null },
  });
  expect(JSON.stringify(events)).not.toContain(page.key);
  expect(JSON.stringify(events)).not.toContain(page.uri);
  pending[1].reply({ Ok: published });
  await Promise.resolve();
  expect(shown.length).toBe(1);
  pending[3].reply({ Ok: idle });
  await Promise.resolve();
  expect(shown.at(-1)).toEqual({ ...page, offline: true });
  pending[4].reply({ Ok: published });
  await Promise.resolve();
  expect(shown.at(-1)).toEqual({ ...page, offline: false });
  expect(pending.filter((item) => item.op === "openBrowser")).toHaveLength(1);
  pending[5].reply({ Ok: sample });
  await Promise.resolve();
  expect(shown.at(-1)).toBeNull();
  expect(pending[6].op).toBe("closeBrowser");
  client.stop();
});

test("a stale launch cannot cross revocation, backgrounding or a new native session", async () => {
  for (const background of [false, true]) {
    const { client, pending } = setup();
    const shown: (BrowserPreview | null)[] = [];
    client.showBrowser = (value) => shown.push(value);
    client.start("private");
    pending[0].reply({ Ok: published });
    await Promise.resolve();
    const ready = client.dispatch(launch);
    if (background) {
      client.stop();
      client.start("other");
    } else {
      pending[1].reply({ Ok: sample });
      await Promise.resolve();
    }
    pending[2].reply({ Ok: page });
    await ready;
    expect(shown).toEqual([]);
    expect(pending.at(-1)).toMatchObject({ op: "closeBrowser", session: 1 });
    client.stop();
  }
});

test("background closes a live preview and foreground needs a fresh grant snapshot and tap", async () => {
  const { client, pending, events } = setup();
  const shown: (BrowserPreview | null)[] = [];
  client.showBrowser = (value) => shown.push(value);
  client.start("private");
  pending[0].reply({ Ok: published });
  await Promise.resolve();
  const ready = client.dispatch(launch);
  pending[2].reply({ Ok: page });
  await ready;
  client.stop();
  expect(shown.at(-1)).toBeNull();
  expect(pending[3]).toMatchObject({ op: "closeBrowser", session: 1 });
  client.start("private");
  await client.dispatch(launch);
  expect(events.at(-1)).toMatchObject({ result: { Err: "unavailable" } });
  pending[4].reply({ Ok: published });
  await Promise.resolve();
  expect(pending.filter((item) => item.op === "openBrowser")).toHaveLength(1);
  const second = client.dispatch(launch);
  expect(pending[6]).toMatchObject({ op: "openBrowser", session: 2 });
  const next = { ...page, key: "d".repeat(64) };
  pending[6].reply({ Ok: next });
  await second;
  pending[3].reply({ Ok: null });
  await Promise.resolve();
  expect(shown.at(-1)).toEqual({ ...next, offline: false });
  expect(JSON.stringify(events)).not.toContain(next.key);
  client.stop();
});

const offer = {
  ticket: `open:${"1".repeat(32)}`,
  scope: "f".repeat(64),
  revision: 3,
  writer: "mac",
};
const direct: Extract<PageMessage, { type: "openLocalSite" }> = {
  type: "openLocalSite",
  id: 7,
  target: "mac",
  offer,
  url: `${url}orders?x=1#item`,
};
const opened = { ...page, grant, url: direct.url };
function snapshot(active = false) {
  return {
    ...sample,
    nodes: {
      mac: {
        online: true,
        snapshot: {
          revision: active ? 2 : 1,
          plugins: {
            node: { id: "mac" },
            settings: { scope: offer.scope },
            plugins: {
              browser: {
                status: "enabled",
                digest: null,
                revision: offer.revision,
                writer: "mac",
              },
            },
            browser: {
              proxyVersion: 1,
              open: active ? `open:${"2".repeat(32)}` : offer.ticket,
              share: active ? { id: grant, direct: true } : null,
            },
          },
        },
      },
    },
  };
}

async function startDirect() {
  const state = setup();
  const shown: (BrowserPreview | null)[] = [];
  state.client.showBrowser = (value) => shown.push(value);
  state.client.start("private");
  state.pending[0].reply({ Ok: snapshot() });
  await Promise.resolve();
  return { ...state, shown };
}

test("a single direct action waits for its own grant in either delivery order and never resumes in the background", async () => {
  for (const viewFirst of [true, false]) {
    const { client, pending, events, shown } = await startDirect();
    const first = client.dispatch(direct);
    expect(pending[2]).toMatchObject({ op: "openLocalSite", attempt: 1 });
    await client.dispatch(direct);
    await client.dispatch({ ...direct, id: 8 });
    expect(pending).toHaveLength(3);
    const publish = () => pending[1].reply({ Ok: snapshot(true) });
    const complete = () => pending[2].reply({ Ok: opened });
    (viewFirst ? publish : complete)();
    await Promise.resolve();
    expect(shown).toEqual([]);
    (viewFirst ? complete : publish)();
    await first;
    expect(shown).toEqual([{ ...page, url: direct.url, offline: false }]);
    expect(events.at(-1)).toMatchObject({ id: 7, result: { Ok: null } });
    expect(JSON.stringify(events)).not.toContain(page.key);
    expect(JSON.stringify(events)).not.toContain(page.uri);
    expect(JSON.stringify(events)).not.toContain(direct.url);
    pending[3].reply({ Ok: idle });
    await Promise.resolve();
    expect(shown.at(-1)).toBeNull();
    expect(pending[4].op).toBe("closeBrowser");
    pending[5].reply({ Ok: snapshot(true) });
    await Promise.resolve();
    expect(shown).toHaveLength(2);
    expect(pending.filter((p) => p.op === "openLocalSite")).toHaveLength(1);
    client.stop();
  }
});

test("a stale, revoked or replaced owner never opens a late native page", async () => {
  for (const change of [
    "phone",
    "node",
    "scope",
    "revision",
    "disabled",
    "digest",
    "replaced",
    "revoked",
    "cancel",
    "url",
    "stop",
  ]) {
    const { client, pending, shown, controls } = await startDirect();
    const first = client.dispatch(direct);
    const fresh = snapshot(true);
    const data = fresh.nodes.mac.snapshot.plugins;
    const plugin = data.plugins.browser;
    switch (change) {
      case "phone":
        fresh.phoneId = "other";
        break;
      case "node":
        data.node.id = "other";
        break;
      case "scope":
        data.settings.scope = "e".repeat(64);
        break;
      case "revision":
        plugin.revision++;
        break;
      case "disabled":
        plugin.status = "disabled";
        break;
      case "digest":
        Object.assign(plugin, { digest: "changed" });
        break;
      case "replaced":
        data.browser.share = { id: "f".repeat(32), direct: true };
        break;
      case "revoked":
        data.browser.share = null;
        break;
      case "cancel":
        await client.dispatch({ type: "cancelLocalSite", id: direct.id });
        break;
      case "stop":
        client.stop();
        break;
    }
    pending[1].reply({ Ok: fresh });
    await Promise.resolve();
    pending[2].reply({ Ok: change === "url" ? { ...opened, url } : opened });
    await first;
    expect(shown).toEqual([]);
    expect(pending.at(-1)?.op).toBe("closeBrowser");
    if (
      [
        "cancel",
        "scope",
        "stop",
        "revision",
        "disabled",
        "digest",
        "node",
        "phone",
      ].includes(change)
    )
      expect(controls).toContain("cancelOpen");
    client.stop();
  }
});

test("old offers, reordered requests and generic dispatch cannot open a site or replay an uncertain outcome", async () => {
  const { client, pending, shown, events } = await startDirect();
  await client.dispatch({ ...direct, id: 1, target: "other" });
  await client.dispatch({ ...direct, id: 2, url: "http://example.test/" });
  await client.dispatch({
    ...direct,
    id: 3,
    offer: { ...offer, writer: "other" },
  });
  await client.dispatch({
    ...direct,
    id: 4,
    offer: { ...offer, ticket: `open:${"f".repeat(32)}` },
  });
  await client.dispatch({
    ...command,
    action: { plugin: "browser", action: "openLocalSite", payload: direct.url },
  });
  await client.dispatch({ type: "cancelLocalSite", id: 6 });
  await client.dispatch({ ...direct, id: 6 });
  expect(pending).toHaveLength(2);
  const sent = client.dispatch(direct);
  pending[2].reply({ Err: "outcome_unknown" });
  await sent;
  expect(events.at(-1)).toMatchObject({ result: { Err: "outcome_unknown" } });
  await client.dispatch(direct);
  expect(pending).toHaveLength(3);
  const later = client.dispatch({ ...direct, id: 8 });
  expect(pending[3]).toMatchObject({ op: "openLocalSite", attempt: 2 });
  pending[3].reply({ Err: "busy" });
  await later;
  expect(shown).toEqual([]);
  client.stop();
});
