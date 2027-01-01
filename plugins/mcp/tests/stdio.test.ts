import { expect, test } from "bun:test";
import type { ToolCall } from "../contract";
import { clientConfig } from "../setup";
import { localCall, options, serve, session } from "../stdio";

const profile = "/synthetic/profile";
const config = { profile, allowWrite: false };
function frame(method: string, params = {}, id?: number | string) {
  return JSON.stringify({ jsonrpc: "2.0", method, params, id });
}
const initialize = frame(
  "initialize",
  {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
  0,
);
const ready = frame("notifications/initialized");
const list = frame("tools/list", {}, 1);
const invoke = (name: string, args: unknown) =>
  frame("tools/call", { name, arguments: args }, "req");
const start = {
  command: "turns.start",
  chatId: "chat",
  operationId: "operation",
  text: "Summarize.",
} as const;

async function open(allowWrite = false) {
  const calls: ToolCall[] = [];
  const handle = session({ profile, allowWrite }, async (call) => {
    calls.push(call);
    return { ok: true };
  });
  await handle(initialize);
  await handle(ready);
  return { calls, handle };
}

test("setup produces separate argv values and never grants implicit writes", () => {
  const path = '/user/Inf "test"/plugins/mcp/stdio.ts';
  for (const allowWrite of [false, true]) {
    const client = JSON.parse(clientConfig(path, profile, allowWrite))
      .mcpServers.inf;
    expect(client.command).toBe("bun");
    expect(client.args[0]).toBe(path);
    expect(options(client.args.slice(1), "/fallback")).toEqual({
      profile,
      allowWrite,
    });
  }
  expect(clientConfig("relative", profile, true)).toBe("");
  expect(clientConfig(path, "~/profile", true)).toBe("");
  expect(clientConfig(path, "/bad\npath", true)).toBe("");
  expect(options([], profile)).toEqual(config);
  for (const argv of [
    [],
    ["--profile", "relative"],
    ["--profile"],
    ["--profile", profile, "--allow-write=true"],
    ["--allow-write", "--allow-write", "--profile", profile],
    ["--node", "remote"],
    ["--profile", profile, "--profile", "/other"],
  ])
    expect(() => options(argv)).toThrow();
});

test("negotiates the protocol and requires initialized before dispatch", async () => {
  const handle = session(config, async () => {
    throw Error("No tool calls expected");
  });
  expect(await handle(list)).toMatchObject({ error: { code: -32002 } });
  expect(await handle(initialize)).toMatchObject({
    id: 0,
    result: {
      protocolVersion: "2025-11-25",
      serverInfo: { name: "inf.mcp", version: "1.0.1" },
      capabilities: { tools: {} },
    },
  });
  expect(await handle(list)).toMatchObject({ error: { code: -32002 } });
  expect(await handle(ready)).toBeUndefined();
  expect(await handle(initialize)).toMatchObject({ error: { code: -32600 } });
  expect(await handle(frame("ping", {}, "hello"))).toEqual({
    jsonrpc: "2.0",
    id: "hello",
    result: {},
  });
  expect(await handle(frame("resources/list", {}, 7))).toMatchObject({
    id: 7,
    error: { code: -32601 },
  });
  expect(await handle("bad")).toMatchObject({
    id: null,
    error: { code: -32700 },
  });
  expect(await handle("[]")).toMatchObject({
    id: null,
    error: { code: -32600 },
  });
  for (const version of ["2025-03-26", "unknown"]) {
    const negotiate = session(config);
    expect(
      await negotiate(frame("initialize", { protocolVersion: version }, 4)),
    ).toMatchObject({
      result: {
        protocolVersion: version === "unknown" ? "2025-11-25" : version,
      },
    });
  }
});

test("read-only sessions hide run, block direct calls and reserve includeWrite", async () => {
  const { handle, calls } = await open();
  expect(await handle(list)).toMatchObject({
    result: {
      tools: [
        { name: "search", annotations: { readOnlyHint: true } },
        { name: "read", annotations: { readOnlyHint: true } },
      ],
    },
  });
  expect(JSON.stringify(await handle(list))).not.toContain('"run"');
  expect(await handle(invoke("run", start))).toMatchObject({
    result: { isError: true },
  });
  for (const [name, args] of [
    ["configure", { allowWrite: true }],
    ["status", {}],
    ["search", { includeWrite: true }],
    ["read", start],
    ["read", { command: "chats.list", profile: "/other" }],
    ["read", { code: "return 1" }],
    ["read", { command: "process.run" }],
    ["read", null],
  ] as const) {
    expect(await handle(invoke(name, args))).toMatchObject({
      id: "req",
      error: { code: -32602 },
    });
  }
  expect(await handle(invoke("search", { query: "list" }))).toMatchObject({
    result: {
      isError: false,
      content: [{ type: "text", text: '{"ok":true}' }],
    },
  });
  expect(calls).toEqual([
    { method: "search", params: { query: "list", includeWrite: false } },
  ]);
});

test("write-enabled sessions expose exactly three tools and ignore notification-shaped writes", async () => {
  const { handle, calls } = await open(true);
  expect(await handle(list)).toMatchObject({
    result: {
      tools: [
        { name: "search", annotations: { readOnlyHint: true } },
        { name: "read", annotations: { readOnlyHint: true } },
        {
          name: "run",
          annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
          },
        },
      ],
    },
  });
  expect(
    await handle(frame("tools/call", { name: "run", arguments: start })),
  ).toBeUndefined();
  expect(
    await handle(invoke("run", { ...start, shell: "echo" })),
  ).toMatchObject({ error: { code: -32602 } });
  await handle(invoke("search", {}));
  await handle(invoke("read", { command: "chats.list" }));
  await handle(invoke("run", start));
  expect(calls).toEqual([
    { method: "search", params: { includeWrite: true } },
    { method: "read", params: { command: "chats.list" } },
    { method: "run", params: start },
  ]);
});

test("only fixed local plugin.call frames reach Inf CLI and errors do not leak paths", async () => {
  const sent: unknown[] = [];
  const handle = session(
    { profile, allowWrite: true },
    localCall(profile, async (command) => {
      sent.push(command);
      if (sent.length === 1)
        return JSON.stringify({ id: 1, result: { chats: [] } });
      return JSON.stringify({
        id: 1,
        error: { code: "timeout", message: "/private/path" },
      });
    }),
  );
  await handle(initialize);
  await handle(ready);
  const read = { command: "chats.list" };
  expect(await handle(invoke("read", read))).toMatchObject({
    id: "req",
    result: { content: [{ type: "text", text: '{"chats":[]}' }] },
  });
  const reply = await handle(invoke("run", start));
  expect(reply).toMatchObject({ result: { isError: true } });
  expect(JSON.stringify(reply)).toContain("Do not retry");
  expect(JSON.stringify(reply)).not.toContain("/private/path");
  expect(sent).toEqual([
    {
      profile,
      method: "plugin.call",
      params: { plugin: "inf.mcp", method: "read", params: read },
    },
    {
      profile,
      method: "plugin.call",
      params: { plugin: "inf.mcp", method: "run", params: start },
    },
  ]);
});

test("line transport preserves split UTF-8, drops oversized frames and recovers at the next newline", async () => {
  const replies: string[] = [];
  const { handle, calls } = await open();
  const data = Buffer.from(
    [
      invoke("search", { query: "чат" }),
      "x".repeat(131073),
      "bad",
      frame("ping", {}, 9),
    ].join("\r\n"),
  );
  const cut = data.indexOf("ч") + 1;
  async function* input() {
    yield data.subarray(0, cut);
    yield data.subarray(cut, 24000);
    yield data.subarray(24000);
  }
  await serve(input(), async (line) => replies.push(line), handle);
  expect(calls).toEqual([
    { method: "search", params: { query: "чат", includeWrite: false } },
  ]);
  expect(replies.every((line) => line.endsWith("\n"))).toBe(true);
  expect(replies.map((line) => JSON.parse(line))).toMatchObject([
    { id: "req", result: { isError: false } },
    { id: null, error: { code: -32600 } },
    { id: null, error: { code: -32700 } },
    { id: 9, result: {} },
  ]);
});

test("real Bun entry reads stdin and fails closed on a missing local endpoint", async () => {
  const missing = `${import.meta.dir}/missing-core-profile`;
  const child = Bun.spawn(
    [process.execPath, `${import.meta.dir}/../stdio.ts`, "--profile", missing],
    {
      stdin: new Blob([
        `${[initialize, ready, invoke("search", {}), frame("ping", {}, 8)].join("\n")}\n`,
      ]),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [out, err, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(exit).toBe(0);
  expect(err).toBe("");
  expect(out).not.toContain(missing);
  expect(
    out
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toMatchObject([
    { id: 0, result: { serverInfo: { name: "inf.mcp" } } },
    { id: "req", result: { isError: true } },
    { id: 8, result: {} },
  ]);
});
