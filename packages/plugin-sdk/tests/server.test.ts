import { afterEach, expect, test } from "bun:test";
import conversation from "../../../plugins/conversation/server";
import notes from "../../../plugins/notes/server";
import projects from "../../../plugins/projects/server";
import { parseMigrations } from "../build";
import { definePlugin, type Input } from "../src/server";
import provider from "./fixtures/echo/server";

type Bridge = { __infCall?: (method: string, params: string) => string };
const bridge = globalThis as Bridge;
const original = bridge.__infCall;
afterEach(() => {
  bridge.__infCall = original;
});

function mockHost(handler: (method: string, params: Input) => unknown) {
  const calls: [string, Input][] = [];
  bridge.__infCall = (method, raw) => {
    const params = JSON.parse(raw);
    calls.push([method, params]);
    return JSON.stringify({ ok: true, value: handler(method, params) });
  };
  return calls;
}

test("a plugin can compose a project, workspace and first chat", async () => {
  const calls = mockHost((method) => {
    if (method === "projects.create") return { id: "p", name: "example" };
    if (method === "workspaces.attach") return { id: "w" };
    return { id: "c" };
  });
  await projects("open", { path: "/repo" });
  expect(calls).toEqual([
    ["projects.create", { path: "/repo" }],
    ["workspaces.attach", { path: "/repo", projectId: "p" }],
    ["chats.create", { workspaceId: "w", title: "example" }],
  ]);
});

test("chat preference is resolved by the plugin and an explicit provider wins", async () => {
  const input = { chatId: "c", text: "  hello ", operationId: "op" };
  const calls = mockHost((method) =>
    method === "chats.get"
      ? { id: "c", title: "Existing chat", revision: 1 }
      : { value: "saved" },
  );
  await conversation("send", input);
  await conversation("send", {
    ...input,
    operationId: "op2",
    providerId: "chosen",
  });
  expect(calls).toEqual([
    ["values.get", { scope: "chat", id: "c", key: "providerId" }],
    ["chats.get", { chatId: "c" }],
    ["turns.start", { ...input, providerId: "saved" }],
    ["chats.get", { chatId: "c" }],
    ["turns.start", { ...input, operationId: "op2", providerId: "chosen" }],
  ]);
});

test("a per-chat default model follows its provider and does not override an explicit choice", async () => {
  const input = { chatId: "c", text: "hello", operationId: "send" };
  const calls = mockHost((method) =>
    method === "chats.get"
      ? { id: "c", title: "Existing chat", revision: 1 }
      : { value: { providerId: "agent", model: "chosen" } },
  );
  await conversation("send", input);
  expect(calls.at(-1)).toEqual([
    "turns.start",
    { ...input, providerId: "agent", model: "chosen" },
  ]);
  await conversation("send", { ...input, operationId: "next", model: "other" });
  expect(calls.at(-1)).toEqual([
    "turns.start",
    { ...input, operationId: "next", providerId: "agent", model: "other" },
  ]);
});

test("invalid inputs and unknown methods do not reach the host", async () => {
  const calls = mockHost(() => null);
  await expect(
    conversation("rename", { chatId: "c", title: "X", expectedRevision: -1 }),
  ).rejects.toMatchObject({ code: "invalid_params" });
  await expect(conversation("__proto__", {})).rejects.toMatchObject({
    code: "method_not_found",
  });
  expect(calls).toEqual([]);
});

test("SDK propagates host error codes", async () => {
  const error = { code: "permission_denied", message: "Missing chats.read" };
  bridge.__infCall = () => JSON.stringify({ ok: false, error });
  await expect(conversation("list", {})).rejects.toMatchObject(error);
});

test("an older host cannot silently turn a subchat into a root", async () => {
  const methods: string[] = [];
  bridge.__infCall = (method) => {
    methods.push(method);
    if (method === "values.get")
      return JSON.stringify({ ok: true, value: null });
    return JSON.stringify({
      ok: false,
      error: { code: "method_not_found", message: "Unsupported host method" },
    });
  };
  await expect(
    conversation("subchat", {
      chatId: "parent",
      workspaceId: "workspace",
      operationId: "child",
    }),
  ).rejects.toMatchObject({ code: "method_not_found" });
  expect(methods).toEqual(["values.get", "chats.createChild"]);
});

test("native streams request reuse only when the host advertises support", async () => {
  const plugin = definePlugin((ctx) => {
    ctx.rpc.handle("session", async () => {
      const stream = await ctx.process.spawn({
        binary: "agent",
        operation: "session",
        reusable: true,
      });
      if (stream.reused) await stream.read(5000);
      await stream.stop("thread-key");
      return stream.reused ?? null;
    });
  });
  for (const supported of [false, true]) {
    const calls = mockHost((method) => {
      if (method === "process.spawn")
        return {
          id: "stream",
          cwd: "/workspace",
          ...(supported ? { canKeepAlive: true, reused: "thread-key" } : {}),
        };
    });
    expect(await plugin("session", {})).toBe(supported ? "thread-key" : null);
    expect(calls[0]).toEqual([
      "process.spawn",
      { binary: "agent", operation: "session", reusable: true },
    ]);
    expect(calls.at(-1)).toEqual([
      "process.stop",
      supported ? { id: "stream", keepAlive: "thread-key" } : { id: "stream" },
    ]);
    if (supported)
      expect(calls[1]).toEqual([
        "process.read",
        { id: "stream", timeoutMs: 5000 },
      ]);
  }
});

test("a rejected process launch is never retried", async () => {
  const plugin = definePlugin((ctx) => {
    ctx.rpc.handle("session", async () => {
      const stream = await ctx.process.spawn({
        binary: "agent",
        operation: "session",
        reusable: true,
      });
      await stream.stop();
      return null;
    });
  });
  const calls: string[] = [];
  bridge.__infCall = (method) => {
    calls.push(method);
    return JSON.stringify({
      ok: false,
      error: { code: "permission_denied", message: "Denied" },
    });
  };
  await expect(plugin("session", {})).rejects.toMatchObject({
    code: "permission_denied",
  });
  expect(calls).toEqual(["process.spawn"]);
});

test("the JavaScript adapter handles run and respond without external services", async () => {
  const input = {
    chatId: "c",
    turnId: "t",
    providerId: "p",
    text: "/ask Reason?",
  };
  const calls = mockHost(() => null);
  expect(await provider("provider.run", input)).toEqual({
    status: "waiting_for_input",
    question: "Reason?",
  });
  expect(
    await provider("provider.respond", { ...input, answer: "answer" }),
  ).toEqual({ status: "completed" });
  expect(calls).toEqual([
    ["turn.delta", { text: "Echo: " }],
    ["turn.delta", { text: "answer" }],
  ]);
  expect(await provider("provider.run", { ...input, text: "/wait" })).toEqual({
    status: "running",
  });
  await expect(
    provider("provider.run", { ...input, text: "/fail" }),
  ).rejects.toMatchObject({ code: "provider_failed" });
});

test("a plugin can create a chat from its own SQLite row by RPC", async () => {
  const calls = mockHost(() => ({ id: 21, text: "a title" }));
  await notes("chat", { id: 21, workspaceId: "w" });
  expect(calls).toEqual([
    [
      "db.get",
      { sql: "SELECT id, text FROM notes WHERE id = ?", params: [21] },
    ],
    [
      "rpc.call",
      {
        plugin: "inf.projects",
        method: "chat",
        params: { workspaceId: "w", title: "a title" },
      },
    ],
  ]);
});

test("batch supplies explicit parameter lists and keeps statement order", async () => {
  const statements = [
    { sql: "CREATE TABLE t(x)" },
    { sql: "INSERT INTO t VALUES (?)", params: [1] },
  ];
  const plugin = definePlugin((ctx) => {
    ctx.rpc.handle("save", () => ctx.db.batch({ statements }));
  });
  const calls = mockHost(() => []);
  await plugin("save", {});
  expect(calls).toEqual([
    [
      "db.batch",
      { statements: [{ ...statements[0], params: [] }, statements[1]] },
    ],
  ]);
});

test("migration literals are parsed as data and have consecutive versions", () => {
  const input =
    "export const migrations = [{version:1,sql:['CREATE TABLE t(x)'],},];";
  expect(parseMigrations(input)).toEqual([
    { version: 1, sql: ["CREATE TABLE t(x)"] },
  ]);
  expect(() =>
    parseMigrations(input.replace("version:1", "version:2")),
  ).toThrow();
  expect(() =>
    parseMigrations("export const migrations = [sideEffect()]"),
  ).toThrow();
});
