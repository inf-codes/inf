import { afterEach, expect, test } from "bun:test";
import dots from "../gateway/server";

import type { Operation } from "../protocol.ts";
import local from "../server";

const room = "1".repeat(32);
const requestId = "22222222-2222-4222-8222-222222222222";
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
  const token = { configured: true, revision: 1 };
  const gateway: Record<string, unknown> = {
    directory,
    send: { id: "sent", request: requestId },

    history: { items: [reply] },
  };
  const errors: Record<string, string> = {};
  const bindings: unknown[] = [];
  let afterRequest: (op: Operation) => void = () => {};
  host.__infCall = (method, args) => {
    const input = JSON.parse(args);
    const key = [input.scope, input.id, input.key].join("/");
    const ok = (value: unknown) => JSON.stringify({ ok: true, value });
    const fail = (code: string, message = code) =>
      JSON.stringify({ ok: false, error: { code, message } });
    switch (method) {
      case "secrets.status":
        expect(input.set).toBe("dots");
        expect(["account", "token"]).toContain(input.key);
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
      case "companion.request": {
        expect(Object.keys(input).sort()).toEqual(["input", "secret"]);
        expect(input.secret).toEqual({
          set: "dots",
          key: "account",
          revision: token.revision,
        });
        bindings.push(input.secret);
        if (errors.companion) return fail(errors.companion);
        const body: Operation = input.input;
        requests.push(body);
        afterRequest(body);
        return ok({
          status: Number(errors[body.op] ?? 200),
          body: gateway[body.op],
        });
      }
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
    token,
    gateway,
    errors,
    bindings,
    hook(fn: typeof afterRequest) {
      afterRequest = fn;
    },
  };
}

test("missing credentials prompt for setup without retrying or falling back to HTTP", async () => {
  const s = setup();
  s.token.configured = false;
  s.token.revision = 0;
  const connect = (secretRevision: number) =>
    local("refresh", { expectedRevision: 0, secretRevision, connect: true });
  s.errors.companion = "companion_missing";
  await expect(connect(0)).rejects.toMatchObject({ code: "dots_build" });
  expect(s.requests).toEqual([]);
  s.errors.companion = "";
  s.errors.directory = "412";
  expect(await connect(0)).toMatchObject({ needsAccount: true, loaded: false });
  expect(s.requests).toEqual([{ op: "directory" }]);
  s.token.revision = 1;
  s.token.configured = true;
  s.errors.directory = "200";
  await expect(connect(0)).rejects.toMatchObject({ code: "revision_conflict" });
  expect(await connect(1)).toMatchObject({ selected: first.id, token: true });
  expect(s.requests).toHaveLength(2);
  s.token.revision = 2;
  s.token.configured = false;
  expect(await local("status", {})).toMatchObject({
    loaded: false,
    revision: 2,
  });

  expect(
    await local("refresh", { expectedRevision: 2, connect: true }),
  ).toMatchObject({ needsAccount: true });
  expect(s.requests).toHaveLength(2);
});

const connect = (expectedRevision = 0) =>
  local("refresh", { expectedRevision, connect: true });
const message = {
  dot: "one",
  text: "Hello",
  request: requestId,
  expectedRevision: 1,
};
const offer =
  "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
const start = {
  dot: "one",
  action: "start",
  offer,
  expectedRevision: 1,
  connection: 1,
};

test("a voice receipt survives redelivery, a fresh request UUID, and an uncertain POST", async () => {
  const s = setup();
  await connect();
  const key = "a".repeat(64);
  const voice = { ...message, voiceKey: key, control: 2, expectedRevision: 2 };
  await expect(
    local("message", { ...voice, expectedRevision: 1 }),
  ).rejects.toMatchObject({ code: "revision_conflict" });
  await local("configure", { expectedRevision: 1, dot: "one", control: true });
  await expect(
    local("message", { ...voice, voiceKey: "invalid" }),
  ).rejects.toThrow();
  s.errors.send = "502";
  await expect(local("message", voice)).rejects.toMatchObject({
    code: "dots_transport",
  });
  expect(
    await local("message", { ...voice, request: crypto.randomUUID() }),
  ).toEqual({ duplicate: true });
  expect(s.requests.filter((r) => r.op === "send")).toHaveLength(1);
  expect(JSON.stringify([...s.values])).not.toContain(message.text);
  await local("configure", { expectedRevision: 2, dot: "one", control: false });
  await expect(
    local("message", {
      ...voice,
      expectedRevision: 3,
      voiceKey: "b".repeat(64),
    }),
  ).rejects.toThrow();
  expect(s.requests.filter((r) => r.op === "send")).toHaveLength(1);
});

test("the first active Dot opens directly without a workspace, turn or model catalog", async () => {
  const s = setup();
  s.gateway.directory = { ...directory, dots: [paused, first, second] };
  expect(await local("status", {})).toMatchObject({ loaded: false });
  expect(s.requests).toEqual([]);
  const data = await connect();
  expect(data).toMatchObject({ selected: first.id, loaded: true, voice: true });
  expect(JSON.stringify(data)).not.toContain(room);
  expect(JSON.stringify(data)).not.toContain(directory.owner);
  expect(await local("message", message)).toEqual({
    id: "sent",
    request: requestId,
  });
  expect(s.requests).toEqual([
    { op: "directory" },
    {
      op: "send",
      owner: directory.owner,
      dot: first.id,
      room,
      request: requestId,
      text: "Hello",
    },
  ]);
  expect(await local("history", { dot: "one", expectedRevision: 1 })).toEqual([
    reply,
  ]);
  expect(s.requests.map((x) => x.op)).toEqual(["directory", "send", "history"]);
  expect(new Set(s.values.keys())).toEqual(new Set(["profile//directory"]));
  for (const method of ["catalog", "provider.run", "provider.respond"])
    await expect(local(method, {})).rejects.toThrow();
});

test("empty and paused directories cannot receive messages, and refreshing keeps the chosen room", async () => {
  const s = setup();
  for (const [rev, dots] of [[], [paused]].entries()) {
    s.gateway.directory = { ...directory, dots };
    expect(await connect(rev)).toMatchObject({ selected: "", loaded: true });
    await expect(
      local("message", { ...message, expectedRevision: rev + 1 }),
    ).rejects.toMatchObject({ code: "revision_conflict" });
  }
  s.gateway.directory = directory;
  expect(await connect(2)).toMatchObject({ selected: "one" });
  const changed = await local("configure", { expectedRevision: 3, dot: "two" });
  expect(changed).toMatchObject({ selected: "two", connection: 4 });
  expect(await connect(4)).toMatchObject({ selected: "two", connection: 4 });
  s.gateway.directory = {
    ...directory,
    dots: [first, { ...second, room: "9".repeat(32) }],
  };
  expect(await connect(5)).toMatchObject({ selected: "" });
  expect(s.requests.every((op) => op.op === "directory")).toBe(true);
});

test("a stale floating window cannot send to a different Dot or account", async () => {
  const s = setup();
  await connect();
  for (const change of [
    { request: "invalid" },
    { text: " " },
    { text: "x".repeat(10001) },
    { dot: "two" },
    { expectedRevision: 0 },
  ]) {
    await expect(local("message", { ...message, ...change })).rejects.toThrow();
  }
  s.token.revision = 2;
  await expect(local("message", message)).rejects.toMatchObject({
    code: "revision_conflict",
  });
  expect(s.requests).toEqual([{ op: "directory" }]);
  expect(await local("status", {})).toMatchObject({ loaded: false });
});

test("a missing acknowledgement is never replayed and a rejected account disconnects", async () => {
  const s = setup();
  await connect();
  s.gateway.send = { request: crypto.randomUUID(), id: "wrong" };
  await expect(local("message", message)).rejects.toMatchObject({
    code: "dots_response",
  });
  expect(s.requests.filter((x) => x.op === "send")).toHaveLength(1);
  s.errors.history = "403";
  await expect(
    local("history", { dot: "one", expectedRevision: 1 }),
  ).rejects.toMatchObject({ code: "dots_access" });
  expect(await local("status", {})).toMatchObject({ loaded: false });
});

test("call signaling rejects video and stale controls without disconnecting the text room", async () => {
  const s = setup();
  await connect();
  for (const change of [
    { offer: `${offer}m=video 9 RTP/AVP 96\r\n` },
    { dot: "two" },
    { connection: 0 },
    { offer: "" },
    { call: "rtc_other" },
  ]) {
    await expect(local("voice", { ...start, ...change })).rejects.toThrow();
  }
  expect(s.requests).toHaveLength(1);
  for (const [status, code] of [
    ["403", "dots_voice_denied"],
    ["409", "dots_voice_busy"],
    ["429", "dots_voice_limit"],
  ]) {
    s.errors.voice = status;
    await expect(local("voice", start)).rejects.toMatchObject({ code });
    expect(await local("status", {})).toMatchObject({ selected: "one" });
  }
  s.errors.voice = "200";
  s.gateway.voice = {
    call: "rtc_fake",
    attach: true,
    answer: offer,
    extra: "redacted",
  };
  expect(await local("voice", start)).toEqual({
    call: "rtc_fake",
    attach: true,
    answer: offer,
  });
  s.gateway.voice = { ok: true };
  for (const action of ["attach", "stop"]) {
    expect(
      await local("voice", {
        dot: "one",
        connection: 1,
        expectedRevision: 1,
        action,
        call: "rtc_fake",
      }),
    ).toEqual({ ok: true });
  }
  expect(JSON.stringify([...s.values])).not.toContain("rtc_fake");
});

test("an operator-pinned gateway only supports text and never receives a call or another token", async () => {
  const s = setup();
  expect(
    await dots("refresh", { expectedRevision: 0, connect: true }),
  ).toMatchObject({ voice: false, selected: "one" });
  await expect(dots("voice", start)).rejects.toMatchObject({
    code: "dots_voice_denied",
  });
  await expect(
    dots("authorize", {
      expectedRevision: 1,
      action: "browser",
      secretRevision: 1,
    }),
  ).rejects.toThrow();
  expect(await dots("message", message)).toEqual({
    id: "sent",
    request: requestId,
  });
  expect(s.requests.map((x) => x.op)).toEqual(["directory", "send"]);
  expect(s.bindings).toEqual([]);
});
