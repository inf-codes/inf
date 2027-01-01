import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { Input, Statement, Turn } from "@inf.codes/plugin-sdk/server";
import { migrations } from "../migrations";
import type { Channel, Status, Sync } from "../model";
import manifest from "../plugin.json";
import server from "../server";

const secret = "private-question-and-command";
const chatId = "chat-1";
const nodeId = "node-1";
const device = "test-device";
const token = "ExponentPushToken[test-device]";
const host = globalThis as {
  __infCall?: (method: string, params: string) => string;
};
const original = host.__infCall;
let db: Database;
let time: number;
let clock: ReturnType<typeof spyOn<typeof Date, "now">>;
let chat: { id: string; title: string; archived: boolean; updatedAt: number };
let deleted: boolean;
let last: Partial<Turn> | null;
let posts: { endpoint: string; body: unknown }[];
let jobs: Input[];
let response: unknown;
let calls: string[];
function run({ sql, params = [] }: Statement) {
  return db.query(sql).run(...params);
}

beforeEach(() => {
  db = new Database(":memory:", { strict: true });
  for (const migration of migrations)
    for (const sql of migration.sql) db.run(sql);
  time = Date.now() + 1000;
  clock = spyOn(Date, "now").mockImplementation(() => time);
  chat = {
    id: chatId,
    title: secret,
    archived: false,
    updatedAt: time - 2_000,
  };
  deleted = false;
  last = null;
  calls = [];
  jobs = [];
  posts = [];
  response = { data: [{ id: "ticket", status: "ok" }] };
  host.__infCall = (method, params) => {
    calls.push(method);
    const input = JSON.parse(params);
    let value: unknown;
    switch (method) {
      case "db.all":
        value = db.query(input.sql).all(...input.params);
        break;
      case "db.get":
        value = db.query(input.sql).get(...input.params);
        break;
      case "db.run":
        value = run(input);
        break;
      case "db.batch":
        value = db.transaction(() => input.statements.map(run))();
        break;
      case "chats.list":
        value = deleted ? [] : [chat];
        break;
      case "chats.get":
        expect(input.chatId).toBe(chatId);
        value = chat;
        break;
      case "turns.last":
        expect(input.chatId).toBe(chatId);
        value = last;
        break;
      case "jobs.enqueue":
      case "jobs.run":
        jobs.push(input);
        value = { id: "job" };
        break;
      case "http.request":
        posts.push(input);
        if (response instanceof Error) throw response;
        value = { status: 200, body: response };
        break;
      default:
        throw Error(`Unexpected host callback ${method}`);
    }
    return JSON.stringify({ ok: true, value });
  };
});
afterEach(() => {
  host.__infCall = original;
  clock.mockRestore();
  db.close();
});

function change(
  status: Turn["status"],
  id = "turn",
  interactionId: string | null = null,
  initiator = "inf.conversation",
) {
  chat.updatedAt = ++time;
  last = {
    id,
    chatId,
    executionNodeId: nodeId,
    status,
    interactionId,
    initiator,
    question: secret,
    error: secret,
  };
}
function sync(channel: Channel = "web", extra: Input = {}) {
  return server("sync", {
    client: channel,
    channel,
    allowed: true,
    active: false,
    ...extra,
  }) as Promise<Sync>;
}
function status() {
  return server("status", { chatId, device }) as Promise<Status>;
}
function level(value: string) {
  return server("level", { chatId, level: value });
}
function configure(field: string, value: unknown, expectedRevision = 0) {
  return server("configure", { expectedRevision, field, value });
}
function register(extra: Input = {}) {
  return server("register", { nodeId, device, token, ...extra });
}
function tick() {
  return server("worker.deliver", {
    job: "deliver",
    runId: "job",
    operationId: "test",
    scheduledAt: time,
    params: {},
  });
}

test("optional, least-privilege unified plugin with fixed Expo destinations", () => {
  expect(manifest).toMatchObject({
    id: "inf.push-notifications",
    version: "1.0.1",
    minAppVersion: "1.3.0",
    optional: true,
  });
  expect(manifest.permissions.sort()).toEqual([
    "chats.read",
    "db.own",
    "http.request:expo",
    "http.request:receipts",
    "jobs.run",
    "turns.read",
  ]);
  expect(manifest.http.expo).toEqual({
    method: "POST",
    url: "https://exp.host/--/api/v2/push/send",
  });
  expect(manifest.methods).toContain("worker.deliver");
  expect(manifest.requires.slots).toContain("workbench.overlay/v1");
  for (const method of manifest.methods.filter(
    (m) => !["worker.deliver", "notifications.send"].includes(m),
  )) {
    expect(manifest.viewPermissions).toContain(`rpc:${manifest.id}/${method}`);
  }
});

test("desktop and web share one ID, acknowledge independently and dismiss after a read", async () => {
  await sync("desktop");
  await sync();
  change("completed");
  const early = await sync();
  expect(early.notices).toEqual([]);
  expect(early.next).toBe(2000);
  time += 2000;
  const web = await sync();
  const desktop = await sync("desktop");
  expect(web.notices).toEqual(desktop.notices);
  const [notice] = web.notices;
  expect(notice).toEqual({
    id: expect.stringMatching(/^[a-f0-9]{32}$/),
    chatId,
    nodeId,
    kind: "finished",
  });
  expect(JSON.stringify(web)).not.toContain(secret);
  expect(calls.filter((s) => s === "turns.last")).toHaveLength(1);
  await server("received", { id: notice.id });
  expect((await status()).unread).toHaveLength(1);
  await server("read", { id: notice.id });
  expect((await sync()).notices).toEqual([]);
  expect((await sync("desktop")).dismissed).toEqual([chatId]);
  expect((await status()).unread).toEqual([]);
  chat.updatedAt = ++time;
  await sync();
  time += 3000;
  expect((await sync()).notices).toEqual([]);
  change("failed", "turn-next");
  time += 2500;
  const failure = await sync();
  expect(failure.notices[0].kind).toBe("error");
  expect(failure.notices[0].id).not.toBe(notice.id);
  expect(JSON.stringify(failure)).not.toContain(secret);
  expect(posts).toHaveLength(0);
});

test("initial history, fork copies, cancelled and interrupted turns stay silent", async () => {
  last = { status: "completed", id: "old", chatId, executionNodeId: nodeId };
  expect((await sync()).notices).toEqual([]);
  expect(calls).not.toContain("turns.last");
  for (const state of [
    "running",
    "cancelled",
    "interrupted",
    "completed",
  ] as const) {
    change(
      state,
      state,
      null,
      state === "completed" ? "fork" : "inf.conversation",
    );
    time += 3000;
    expect((await sync()).notices).toEqual([]);
  }
});

test("input-only handles new interactions on the same turn and suppresses resolved questions", async () => {
  await level("input-only");
  change("waiting_for_input", "t", "a");
  await sync();
  change("running", "t");
  time += 2500;
  expect((await sync()).notices).toEqual([]);
  change("waiting_for_input", "t", "b");
  time += 2500;
  const first = (await sync()).notices[0];
  expect(first.kind).toBe("input");
  change("waiting_for_input", "t", "c");
  time += 2500;
  const second = await sync();
  expect(second.notices).toHaveLength(1);
  expect(second.notices[0].id).not.toBe(first.id);
  change("completed", "t");
  time += 2500;
  expect((await sync()).notices).toEqual([]);
  change("failed", "new");
  time += 2500;
  expect((await sync()).notices[0].kind).toBe("error");
  await level("muted");
  expect((await sync()).notices).toEqual([]);
  await level("inherit");
  expect((await status()).own).toBe("inherit");
  expect((await sync()).notices).toEqual([]);
});

test("delegated defaults, explicit chat levels, revision guard and disabling pending channels", async () => {
  const worker = "device:mobile/inf.provider-acp/inf.inf-control";
  change("completed", "a", null, worker);
  time += 3000;
  expect((await sync()).notices).toEqual([]);
  await level("all");
  change("completed", "b", null, worker);
  time += 3000;
  expect((await sync()).notices[0].kind).toBe("finished");
  await configure("webEnabled", false);
  expect((await sync()).notices).toEqual([]);
  await expect(configure("webEnabled", true)).rejects.toMatchObject({
    code: "revision_conflict",
  });
  await configure("webEnabled", true, 1);
  expect((await sync()).notices).toEqual([]);
  await level("inherit");
  await configure("childLevel", "inherit", 2);
  change("completed", "c", null, worker);
  time += 3000;
  expect((await sync()).notices).toHaveLength(1);
  await configure("defaultLevel", "muted", 3);
  expect((await sync()).notices).toEqual([]);
  await expect(configure("defaultLevel", "inherit", 4)).rejects.toMatchObject({
    code: "invalid_params",
  });
  await expect(configure("webEnabled", "true", 4)).rejects.toMatchObject({
    code: "invalid_params",
  });
  await expect(level("unknown")).rejects.toMatchObject({
    code: "invalid_params",
  });
});

test("a focused chat on any device suppresses delivery, with expiring presence", async () => {
  await sync("web");
  await sync("desktop", { focus: chatId, allowed: false });
  change("failed", "a");
  time += 2500;
  expect((await sync()).notices).toEqual([]);
  time += 26_000;
  change("completed", "b");
  time += 2500;
  expect((await sync()).notices).toHaveLength(1);
  await sync("mobile", { focus: chatId });
  expect((await sync()).dismissed).toEqual([chatId]);
  expect((await status()).unread).toEqual([]);
});

test("archiving or deleting before the delay ends cancels queued deliveries", async () => {
  await register();
  change("completed", "a");
  await sync();
  chat.archived = true;
  time += 3000;
  await tick();
  expect((await sync()).notices).toEqual([]);
  chat.archived = false;
  change("failed", "b");
  await sync();
  deleted = true;
  time += 3000;
  await tick();
  expect(posts).toEqual([]);
});

test("recent activity holds other channels for 90 s only on timely acknowledgement", async () => {
  await configure("activeDeviceFirst", true);
  await sync("web", { active: true });
  await sync("desktop");
  change("completed", "a");
  time += 2500;
  const first = (await sync()).notices[0];
  expect((await sync("desktop")).notices).toEqual([]);
  await server("received", { id: first.id });
  time += 89_999;
  expect((await sync("desktop")).notices).toEqual([]);
  time++;
  expect((await sync("desktop")).notices).toEqual([first]);
  await sync("web", { active: true });
  change("completed", "b");
  time += 2500;
  const second = (await sync()).notices[0];
  time += 4999;
  expect((await sync("desktop")).notices).toEqual([]);
  time++;
  expect((await sync("desktop")).notices).toEqual([second]);
  await server("received", { id: second.id });
  expect((await sync("desktop")).notices).toEqual([second]);
});

test("a background tick sends a private Expo alert once, and a silent dismissal on read", async () => {
  await register();
  change("waiting_for_input", "turn", "question-id");
  time += 3000;
  expect(await tick()).toEqual({ accepted: 1 });
  await tick();
  expect(posts).toHaveLength(1);
  const state = await status();
  const id = state.unread[0].id;
  expect(posts[0]).toEqual({
    endpoint: "expo",
    body: [
      {
        to: token,
        title: "inf.codes",
        body: "An agent needs your input.",
        sound: "default",
        priority: "high",
        channelId: "chats",
        data: { id, nodeId, chatId, kind: "input" },
      },
    ],
  });
  expect(JSON.stringify([state, jobs])).not.toContain(token);
  expect(JSON.stringify([state, jobs, posts])).not.toContain(secret);
  expect(state.lastPush).toBe("accepted");
  expect((await sync("mobile")).notices).toEqual([]);
  await server("read", { id });
  await tick();
  await tick();
  expect(posts).toHaveLength(2);
  expect(posts[1].body).toEqual([
    {
      to: token,
      _contentAvailable: true,
      priority: "normal",
      data: { id, nodeId, chatId, kind: "dismiss" },
    },
  ]);
});

test("mobile handoff respects a read before the deadline and does not send tokens in job params", async () => {
  await register();
  await configure("activeDeviceFirst", true);
  await sync("desktop", { active: true });
  change("completed");
  const early = await sync("desktop");
  expect(jobs[0]).toMatchObject({ job: "deliver", dueAt: early.now + 7000 });
  expect(JSON.stringify(jobs)).not.toContain(token);
  time += 2000;
  const [notice] = (await sync("desktop")).notices;
  await server("received", { id: notice.id });
  time += 5000;
  await tick();
  expect(jobs.at(-1)).toMatchObject({ dueAt: early.now + 92000 });
  await server("read", { id: notice.id });
  time += 90_000;
  await tick();
  expect(posts).toEqual([]);
});

test("no registration on renewal alone and an unreachable relay is not retried blindly", async () => {
  await expect(
    register({ token: "https://not-a-token" }),
  ).rejects.toMatchObject({ code: "invalid_params" });
  expect(await register({ renew: true })).toEqual({ registered: false });
  await register();
  response = Error(secret);
  change("failed");
  time += 3000;
  expect(await tick()).toEqual({ accepted: 0 });
  await tick();
  expect(posts).toHaveLength(1);
  const state = await status();
  expect(state.lastPush).toBe("failed");
  expect(JSON.stringify(state)).not.toContain(secret);
  await server("remove", { id: state.devices[0].id });
  expect(await register({ renew: true })).toEqual({ registered: false });
});

test("Expo invalidation removes a token immediately or on receipt, never its replacement", async () => {
  const expired = {
    status: "error",
    details: { error: "DeviceNotRegistered" },
  };
  await register();
  response = { data: [expired] };
  change("completed", "a");
  time += 3000;
  await tick();
  expect((await status()).devices).toHaveLength(0);
  await register();
  response = { data: [{ id: "ticket-a", status: "ok" }] };
  change("completed", "b");
  time += 3000;
  await tick();
  await register({ renew: true, token: "ExpoPushToken[replacement]" });
  response = { data: { "ticket-a": expired } };
  time += 900_000;
  await tick();
  expect(posts.at(-1)).toEqual({
    endpoint: "receipts",
    body: { ids: ["ticket-a"] },
  });
  expect((await status()).devices).toHaveLength(1);
  response = { data: [{ id: "ticket-b", status: "ok" }] };
  change("failed", "c");
  time += 3000;
  await tick();
  response = { data: { "ticket-b": expired } };
  time += 900_000;
  await tick();
  expect((await status()).devices).toEqual([]);
});

test("explicit fixed update and device-only test are idempotent and do not echo user input", async () => {
  await sync();
  change("running");
  await sync();
  const params = { operationId: "manual", chatId, title: secret, body: secret };
  expect(await server("notifications.send", params)).toEqual({ queued: true });
  expect(await server("notifications.send", params)).toEqual({ queued: false });
  const update = await sync();
  expect(update.notices).toHaveLength(1);
  expect(update.notices[0].kind).toBe("update");
  expect(JSON.stringify(update)).not.toContain(secret);
  await server("notifications.test", {
    nodeId,
    channel: "desktop",
    client: "one",
    operationId: "manual",
  });
  expect((await sync("desktop", { client: "two" })).notices).toEqual([]);
  expect((await sync("desktop", { client: "one" })).notices[0].kind).toBe(
    "test",
  );
  expect(posts).toHaveLength(0);
});

test("simultaneous client scans and repeated worker claims produce one alert and one Expo send", async () => {
  await register();
  await sync("web");
  await sync("desktop");
  change("completed");
  time += 2500;
  const [web, desktop] = await Promise.all([sync("web"), sync("desktop")]);
  expect(web.notices).toHaveLength(1);
  expect(web.notices).toEqual(desktop.notices);
  await Promise.all([tick(), tick()]);
  expect(posts).toHaveLength(1);
  expect((await status()).unread).toHaveLength(1);
});

test("reconnecting clients and newly enrolled phones do not receive old alerts", async () => {
  change("completed", "old");
  time += 60_000;
  await register();
  await tick();
  expect((await sync()).notices).toEqual([]);
  expect(posts).toHaveLength(0);
  change("failed", "recent");
  time += 2500;
  expect((await sync()).notices).toHaveLength(1);
  await register({ device: "another", token: "ExpoPushToken[late]" });
  await tick();
  expect(posts[0].body).toHaveLength(1);
  expect(posts[0].body).toMatchObject([{ to: token }]);
  time += 26_000;
  expect((await sync("web", { client: "reconnected" })).notices).toHaveLength(
    0,
  );
  expect((await status()).unread).toHaveLength(1);
});

test("the mobile test targets only the requested registration and respects the channel switch", async () => {
  await register();
  await register({ device: "another", token: "ExpoPushToken[second]" });
  const input = { operationId: "test1", channel: "mobile", nodeId, device };
  expect(await server("notifications.test", input)).toEqual({ queued: true });
  await tick();
  expect(posts[0].body).toMatchObject([
    { to: token, data: { nodeId, chatId: "", kind: "test" } },
  ]);
  await configure("mobileEnabled", false);
  expect(
    await server("notifications.test", { ...input, operationId: "test2" }),
  ).toEqual({ queued: false });
  await tick();
  expect(posts).toHaveLength(1);
});

test("an idle delivery worker avoids empty writes and still expires old records", async () => {
  expect(await tick()).toEqual({ accepted: 0 });
  expect(calls).not.toContain("db.run");
  expect(calls).not.toContain("db.batch");
  expect(calls).not.toContain("chats.list");
  await sync("web");
  calls = [];
  await tick();
  expect(calls).not.toContain("db.batch");
  time += 120_001;
  await tick();
  expect(calls.filter((method) => method === "db.batch")).toHaveLength(1);
  expect(db.query("SELECT id FROM clients").all()).toEqual([]);
  expect(posts).toHaveLength(0);
});

test("presence is read-only without destinations and unchanged check-ins are throttled", async () => {
  await sync("web", { allowed: false, active: true, focus: chatId });
  expect(calls).not.toContain("db.run");
  expect(calls).not.toContain("db.batch");
  expect(calls).not.toContain("chats.list");
  await sync("web", { active: true });
  calls = [];
  time += 5000;
  await sync("web", { active: true });
  expect(calls).not.toContain("db.run");
  await sync("web", { active: true, focus: chatId });
  expect(calls).toContain("db.run");
  expect(db.query("SELECT focus FROM clients").get()).toEqual({
    focus: chatId,
  });
  calls = [];
  time += 10_000;
  await sync("web", { active: true, focus: chatId });
  expect(calls).toContain("db.run");
});
