import { afterEach, expect, test } from "bun:test";
import dots from "../gateway/server";
import manifest from "../plugin.json";
import type { Operation } from "../protocol.ts";
import local from "../server";

const room = "1".repeat(32);
const turnId = "22222222-2222-4222-8222-222222222222";
const prompt = {
  turnId,
  chatId: "local",
  providerId: manifest.id,
  text: "Can you help?",
};
const first = { id: "one", name: "Robin", room, paused: false };
const second = { id: "two", name: "Kai", room: "2".repeat(32), paused: false };
const paused = { id: "three", name: "Ash", room: "3".repeat(32), paused: true };
const directory = { owner: "personal", dots: [first, second, paused] };
const reply = { id: "reply", mine: false, text: "Ready.", at: 42 };
const host = globalThis as {
  __infCall?: (method: string, args: string) => string;
};
const original = host.__infCall;
afterEach(() => {
  host.__infCall = original;
});

function setup() {
  const values = new Map<string, { value: unknown; revision: number }>();
  const requests: Operation[] = [];
  const reports: unknown[] = [];
  const deltas: string[] = [];
  const token = { configured: true, revision: 1 };
  const turn: Record<string, unknown> = {
    id: turnId,
    chatId: "local",
    providerId: manifest.id,
    status: "running",
    initiator: "inf.conversation",
  };
  const gateway: Record<string, unknown> = {
    directory,
    send: { id: "sent", request: turnId },
    wait: { request: turnId, reply },
    history: { items: [reply] },
  };
  const errors: Record<string, string> = {};
  const process: string[] = [];
  let operation: Operation | null = null;
  let afterRequest: (op: Operation) => void = () => {};
  host.__infCall = (method, args) => {
    const input = JSON.parse(args);
    const key = [input.scope, input.id, input.key].join("/");
    const ok = (value: unknown) => JSON.stringify({ ok: true, value });
    const fail = (code: string, message = code) =>
      JSON.stringify({ ok: false, error: { code, message } });
    switch (method) {
      case "secrets.status":
        expect(input).toEqual({ set: "dots", key: "token" });
        return ok(token);
      case "values.get":
        return ok(values.get(key) ?? null);
      case "values.set": {
        const revision = values.get(key)?.revision ?? 0;
        if (input.expectedRevision !== revision)
          return fail("revision_conflict");
        const entry = { revision: revision + 1, value: input.value };
        values.set(key, entry);
        return ok(entry);
      }
      case "turns.get":
        return ok(turn);
      case "turn.report":
        if (turn.status !== "running") return fail("turn_closed");
        reports.push(input);
        return ok(null);
      case "turn.delta":
        if (turn.status !== "running") return fail("turn_closed");
        deltas.push(input.text);
        return ok(null);
      case "process.spawn":
        expect(input).toEqual({ binary: "inf-dots", operation: "request" });
        if (errors.binary) return fail(errors.binary);
        expect(operation).toBeNull();
        process.push("spawn");
        return ok({ id: "test", cwd: "private" });
      case "process.write":
        expect(input.id).toBe("test");
        process.push("write");
        operation = input.message as Operation;
        requests.push(operation);
        return ok(null);
      case "process.closeInput":
        process.push("closeInput");
        return ok(null);
      case "process.read":
        process.push("read");
        if (!operation) throw Error();
        return ok({
          status: Number(errors[operation.op] ?? 200),
          body: gateway[operation.op],
        });
      case "process.stop":
        process.push("stop");
        operation = null;
        return ok(null);
      case "http.request": {
        expect(Object.keys(input).sort()).toEqual(["body", "endpoint"]);
        expect(input.endpoint).toBe("dots");
        const body: Operation = input.body;
        requests.push(body);
        afterRequest(body);
        if (errors[body.op]) return fail("http_status", errors[body.op]);
        return ok({ status: 200, body: gateway[body.op] });
      }
      default:
        throw Error(method);
    }
  };
  return {
    values,
    requests,
    reports,
    deltas,
    token,
    turn,
    gateway,
    errors,
    process,
    hook(fn: typeof afterRequest) {
      afterRequest = fn;
    },
    async connect() {
      await dots("refresh", { expectedRevision: 0 });
      await dots("configure", { expectedRevision: 1, model: first.id });
    },
    configured: () => values.get("profile//configured")?.value,
  };
}

test("local transport is dormant until explicit discovery and pins a chat across transport changes", async () => {
  const s = setup();
  s.token.configured = false;
  expect(await local("catalog", {})).toEqual({ models: [] });
  expect(await local("status", {})).toMatchObject({
    token: false,
    loaded: false,
  });
  expect(s.process).toEqual([]);
  await local("refresh", { expectedRevision: 0 });
  await local("configure", { expectedRevision: 1, model: first.id });
  expect(await local("provider.run", prompt)).toEqual({ status: "completed" });
  expect(s.requests.map((x) => x.op)).toEqual(["directory", "send", "wait"]);
  expect(s.process).toEqual(
    Array(3).fill(["spawn", "write", "closeInput", "read", "stop"]).flat(),
  );
  expect(s.deltas).toEqual(["Ready."]);
  s.token.configured = true;
  expect(await dots("catalog", {})).toEqual({ models: [] });
  await dots("refresh", { expectedRevision: 3 });
  await dots("configure", { expectedRevision: 4, model: first.id });
  await expect(dots("provider.run", prompt)).rejects.toMatchObject({
    code: "dots_room",
  });
});

test("a missing or invalid companion never falls back to HTTP or replays a request", async () => {
  const s = setup();
  s.errors.binary = "binary_untrusted";
  await expect(local("refresh", { expectedRevision: 0 })).rejects.toMatchObject(
    { code: "dots_cli" },
  );
  expect(s.requests).toEqual([]);
  s.errors.binary = "";
  s.errors.directory = "412";
  await expect(local("refresh", { expectedRevision: 0 })).rejects.toMatchObject(
    { code: "dots_cli" },
  );
  expect(s.requests).toEqual([{ op: "directory" }]);
  expect(s.process.at(-1)).toBe("stop");
});

test("unconfigured providers never perform discovery on navigation or start a turn", async () => {
  const s = setup();
  s.token.configured = false;
  expect(await dots("status", {})).toEqual({
    token: false,
    loaded: false,
    dots: [],
    selected: "",
    revision: 0,
  });
  expect(await dots("catalog", {})).toEqual({ models: [] });
  await expect(dots("refresh", { expectedRevision: 0 })).rejects.toMatchObject({
    code: "dots_token",
  });
  await expect(dots("provider.run", prompt)).rejects.toMatchObject({
    code: "dots_setup",
  });
  expect(s.requests).toEqual([]);
});

test("explicit directory, selection, stale device edits, model picker and disconnect", async () => {
  const s = setup();
  const loaded = await dots("refresh", { expectedRevision: 0 });
  expect(loaded).toMatchObject({ loaded: true, selected: "", revision: 1 });
  expect(JSON.stringify(loaded)).not.toContain(room);
  expect(s.configured()).toBe(false);
  expect(await dots("catalog", {})).toEqual({ models: [] });
  await expect(
    dots("configure", { expectedRevision: 0, model: first.id }),
  ).rejects.toMatchObject({ code: "revision_conflict" });
  for (const model of [paused.id, "missing"]) {
    await expect(
      dots("configure", { expectedRevision: 1, model }),
    ).rejects.toMatchObject({ code: "dots_unavailable" });
  }
  await dots("configure", { expectedRevision: 1, model: second.id });
  expect(s.configured()).toBe(true);
  expect(await dots("catalog", {})).toEqual({
    models: [
      { id: "one", name: "Robin", default: false },
      { id: "two", name: "Kai", default: true },
    ],
  });
  await dots("configure", { expectedRevision: 2, model: "" });
  expect(s.configured()).toBe(false);
  expect(await dots("catalog", {})).toEqual({ models: [] });
  expect(s.requests).toEqual([{ op: "directory" }]);
});

test("a paired direct turn sends only original text, once, then waits for its own receipt", async () => {
  const s = setup();
  await s.connect();
  s.turn.initiator = "device:mobile-1/inf.conversation";
  expect(
    await dots("provider.run", {
      ...prompt,
      model: "two",
      history: [{ role: "user", text: "private fork" }],
    }),
  ).toEqual({ status: "completed" });
  const target = {
    owner: "personal",
    dot: "two",
    room: second.room,
    request: turnId,
  };
  expect(s.requests).toEqual([
    { op: "directory" },
    { op: "send", ...target, text: prompt.text },
    { op: "wait", ...target, after: "sent" },
  ]);
  expect(s.reports).toMatchObject([
    { model: "two", canSteer: false },
    { activity: { status: "completed" } },
  ]);
  expect(s.deltas).toEqual(["Ready."]);
  expect(JSON.stringify([...s.values])).not.toContain(prompt.text);
  // A different default must not silently relink the existing room.
  await expect(
    dots("provider.run", { ...prompt, model: "one" }),
  ).rejects.toMatchObject({ code: "dots_room" });
  expect(s.requests.length).toBe(3);
});

test("room bindings survive account changes, blocking cross-account delivery", async () => {
  const s = setup();
  await s.connect();
  await dots("provider.run", prompt);
  s.gateway.directory = { ...directory, owner: "other" };
  await dots("refresh", { expectedRevision: 2 });
  expect(s.configured()).toBe(false);
  await dots("configure", { model: "one", expectedRevision: 3 });
  await expect(dots("provider.run", prompt)).rejects.toMatchObject({
    code: "dots_room",
  });
  expect(s.requests.filter((r) => r.op === "send")).toHaveLength(1);
});

test("history is explicit, chronological, deduplicated and never persisted", async () => {
  const s = setup();
  await s.connect();
  const mine = { id: "out", at: 12, mine: true, text: "prior" };
  s.gateway.history = {
    items: [reply, mine, { ...reply, private: "hide me" }],
  };
  expect(await dots("history", { model: "two", expectedRevision: 2 })).toEqual([
    mine,
    reply,
  ]);
  expect(s.requests.at(-1)).toEqual({
    op: "history",
    owner: "personal",
    dot: second.id,
    room: second.room,
  });
  expect(JSON.stringify([...s.values])).not.toContain("prior");
  s.gateway.history = { items: [{ ...mine, mine: "false" }] };
  await expect(
    dots("history", { model: "one", expectedRevision: 2 }),
  ).rejects.toMatchObject({ code: "dots_response" });
});

test("missing, rotated and denied credentials clear the configured flag", async () => {
  for (const mode of ["missing", "rotation", "403", "401", "409"]) {
    const s = setup();
    await s.connect();
    if (mode === "missing") s.token.configured = false;
    else if (mode === "rotation") s.token.revision++;
    else s.errors.send = `HTTPS endpoint returned ${mode}`;
    await expect(dots("provider.run", prompt)).rejects.toThrow();
    expect(s.configured()).toBe(false);
    expect(await dots("catalog", {})).toEqual({ models: [] });
    expect(s.deltas).toEqual([]);
  }
});

test("reject nested plugin, forwarded, closed, retry, attachment and oversized turns before delivery", async () => {
  const s = setup();
  await s.connect();
  const initial = { ...s.turn };
  for (const changes of [
    { initiator: "device:mobile/inf.automation/inf.conversation" },
    { initiator: "inf.conversation/inf.inf-control" },
    { initiator: null },
    { origin: {} },
    { status: "cancelled" },
    { retryOf: "original" },
  ]) {
    Object.assign(s.turn, changes);
    await expect(dots("provider.run", prompt)).rejects.toThrow();
    for (const key of Object.keys(changes)) s.turn[key] = initial[key];
  }
  for (const change of [
    { attachments: [{ mime: "text/plain", content: "file" }] },
    { text: "a".repeat(10001) },
    { model: paused.id },
  ]) {
    await expect(
      dots("provider.run", { ...prompt, ...change }),
    ).rejects.toThrow();
  }
  await expect(
    dots("provider.respond", { ...prompt, answer: "yes" }),
  ).rejects.toMatchObject({ code: "dots_response" });
  expect(s.requests).toEqual([{ op: "directory" }]);
});

test("an uncertain or mismatched ACK never retries, emits a delta or exposes a transport error", async () => {
  for (const ack of [null, { id: "sent", request: "different" }]) {
    const s = setup();
    await s.connect();
    if (ack === null) s.errors.send = "confidential transport context";
    s.gateway.send = ack;
    await expect(dots("provider.run", prompt)).rejects.toThrow(
      /Check .*messages/,
    );
    expect(s.requests.map((r) => r.op)).toEqual(["directory", "send"]);
    expect(s.deltas).toEqual([]);
  }
});

test("cancel after ACK suppresses polling and cancellation during a wait suppresses output", async () => {
  for (const at of ["send", "wait"] as const) {
    const s = setup();
    await s.connect();
    s.hook((body) => {
      if (body.op === at) s.turn.status = "cancelled";
    });
    await expect(dots("provider.run", prompt)).rejects.toMatchObject({
      code: "turn_closed",
    });
    expect(s.requests.at(-1)?.op).toBe(at);
    expect(s.deltas).toEqual([]);
  }
});

test("delivery without a quick reply completes with a receipt, never a fake assistant message", async () => {
  const s = setup();
  await s.connect();
  s.gateway.wait = { request: turnId, reply: null };
  expect(await dots("provider.run", prompt)).toEqual({ status: "completed" });
  expect(s.deltas).toEqual([]);
  expect(s.reports.at(-1)).toMatchObject({
    activity: { title: expect.stringContaining("later replies") },
  });
});

test("a disconnect or credential rotation during delivery cannot release a late reply", async () => {
  for (const change of ["directory", "token"]) {
    const s = setup();
    await s.connect();
    s.hook((body) => {
      if (body.op !== "wait") return;
      if (change === "directory") {
        s.values.set("profile//directory", { revision: 3, value: null });
        s.values.set("profile//configured", { revision: 3, value: false });
      } else s.token.revision++;
    });
    await expect(dots("provider.run", prompt)).rejects.toMatchObject({
      code: "revision_conflict",
    });
    expect(s.deltas).toEqual([]);
    expect(s.configured()).toBe(false);
  }
});

test("a gateway that repeats room or Dot IDs cannot replace the last valid directory", async () => {
  const s = setup();
  await s.connect();
  for (const bad of [
    { ...second, id: first.id },
    { ...second, room: first.room },
  ]) {
    s.gateway.directory = { owner: "personal", dots: [first, bad] };
    await expect(
      dots("refresh", { expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: "dots_response" });
    expect(await dots("status", {})).toMatchObject({
      revision: 2,
      selected: first.id,
    });
  }
});

test("a mismatched, self-authored or malformed reply cannot become assistant output", async () => {
  for (const wait of [
    { request: "stale", reply },
    { request: turnId, reply: { ...reply, mine: true } },
    { request: turnId, reply: { ...reply, id: "sent" } },
    { request: turnId, reply: { ...reply, text: "" } },
  ]) {
    const s = setup();
    await s.connect();
    s.gateway.wait = wait;
    await expect(dots("provider.run", prompt)).rejects.toMatchObject({
      code: "dots_response",
    });
    expect(s.deltas).toEqual([]);
  }
});
