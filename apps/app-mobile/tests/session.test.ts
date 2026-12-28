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
      const { op, session } = JSON.parse(raw);
      return new Promise((resolve) =>
        pending.push({
          op,
          session,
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
