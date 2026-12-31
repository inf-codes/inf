import { afterEach, expect, test } from "bun:test";
import { object } from "../contract";
import manifest from "../plugin.json";
import server from "../server";
import { localCall, session } from "../stdio";

const host = globalThis as {
  __infCall?: (method: string, raw: string) => string;
};
const original = host.__infCall;
afterEach(() => {
  host.__infCall = original;
});

const chat = {
  id: "c1",
  title: "Plan",
  workspaceId: "w",
  revision: 3,
  pinned: false,
  archived: false,
  updatedAt: 12,
};
const turn = {
  id: "t1",
  chatId: "c1",
  status: "waiting_for_input",
  providerId: "inf.test",
  interactionId: "q1",
  question: "Which date?",
  choices: [],
  activities: [{ command: "private command" }],
  sessionOptions: { token: "private session" },
};
const start = {
  command: "turns.start",
  chatId: "c1",
  operationId: "op-1",
  text: "Summarize the plan.",
};
const respond = {
  command: "turns.respond",
  chatId: "c1",
  turnId: "t1",
  interactionId: "q1",
};

// Only the public SDK's JSON bridge is replaced. Unexpected host operations fail.
function fixture(overrides: Record<string, unknown> = {}) {
  const calls: { method: string; args: Record<string, unknown> }[] = [];
  let row: { revision: number; value: boolean } | null = null;
  const responses: Record<string, unknown> = {
    "chats.get": chat,
    "chats.list": [
      { ...chat, id: "c0", title: "Past plan", updatedAt: 2 },
      chat,
      { ...chat, id: "c2", title: "Later", updatedAt: 18 },
      { ...chat, id: "c3", title: "Draft plan", archived: true },
    ],
    "turns.last": turn,
    "turns.get": turn,
    "rpc.call": {
      providerId: "inf.test",
      model: "selected",
      suggestedProviderId: "other",
    },
    "turns.start": { ...turn, id: "t2", status: "running" },
    "turns.respond": { ...turn, status: "running" },
    ...overrides,
  };
  host.__infCall = (method, raw) => {
    const args = JSON.parse(raw);
    calls.push({ method, args });
    if (method === "values.get" || method === "values.set") {
      expect(args).toMatchObject({ scope: "profile", key: "allowWrite" });
      if (method === "values.set") {
        const revision = row?.revision ?? 0;
        if (revision !== args.expectedRevision)
          return JSON.stringify({
            ok: false,
            error: { code: "revision_conflict", message: "Value was changed" },
          });
        row = { value: args.value, revision: revision + 1 };
      }
      return JSON.stringify({ ok: true, value: row });
    }
    if (!Object.hasOwn(responses, method)) throw Error(method);
    return JSON.stringify({ ok: true, value: responses[method] });
  };
  return calls;
}

const enable = () =>
  server("configure", { allowWrite: true, expectedRevision: 0 });

test("the same MCP session observes access changes during a chat and answer flow", async () => {
  const calls = fixture();
  const profile = "/synthetic/profile";
  const send = localCall(profile, async ({ params }) => {
    const { method, params: input } = params;
    if (
      params.plugin !== manifest.id ||
      typeof method !== "string" ||
      !object(input)
    )
      throw Error("Unexpected RPC destination");
    try {
      return JSON.stringify({ id: 1, result: await server(method, input) });
    } catch (reason) {
      if (!object(reason)) throw reason;
      return JSON.stringify({
        id: 1,
        error: { code: reason.code, message: reason.message },
      });
    }
  });
  const handle = session({ profile, allowWrite: true }, send);
  await handle(
    '{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}',
  );
  await handle('{"jsonrpc":"2.0","method":"notifications/initialized"}');
  const invoke = async (name: string, args: object) => {
    const response = await handle(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    );
    if (!response || !("result" in response))
      throw Error("Missing tool result");
    const result = response.result as {
      isError: boolean;
      content: [{ text: string }];
    };
    return result.isError
      ? result.content[0].text
      : JSON.parse(result.content[0].text);
  };
  expect(await invoke("search", { query: "answer" })).toEqual({ commands: [] });
  const overview = await invoke("read", {
    command: "chats.overview",
    chatId: "c1",
  });
  const reply = {
    command: "turns.respond",
    chatId: overview.chat.id,
    turnId: overview.pending.turnId,
    interactionId: overview.pending.interactionId,
    answer: "Friday",
  };
  expect(await invoke("run", reply)).toContain("Access denied");
  await enable();
  expect(await invoke("search", { query: "answer" })).toMatchObject({
    commands: [{ command: "turns.respond" }],
  });
  expect(await invoke("run", reply)).toMatchObject({
    id: "t1",
    status: "running",
  });
  await server("configure", { allowWrite: false, expectedRevision: 1 });
  expect(await invoke("run", reply)).toContain("Access denied");
  expect(calls.filter(({ method }) => method === "turns.respond")).toHaveLength(
    1,
  );
});

test("command search tracks closed manifest schemas and both write gates", async () => {
  fixture();
  const search = async (includeWrite: boolean, query = "", limit = 20) => {
    const result = (await server("search", { includeWrite, query, limit })) as {
      commands: { command: string; tool: "read" | "run" }[];
    };
    return result.commands.map((entry) => entry.command);
  };
  const read = manifest.schemas.read.properties.command.enum;
  const run = manifest.schemas.run.properties.command.enum;
  expect(await search(true)).toEqual(read);
  await enable();
  expect(await search(false)).toEqual(read);
  expect(await search(true)).toEqual([...read, ...run]);
  expect(await search(true, "ANSWER", 1)).toEqual(["turns.respond"]);
  expect(await search(true, "history")).toEqual(["messages.page"]);
  expect(await search(true, "unrelated")).toEqual([]);
  expect(manifest.methods).toEqual(Object.keys(manifest.schemas));
  for (const schema of Object.values(manifest.schemas))
    expect(schema.additionalProperties).toBe(false);
  expect(manifest.optional).toBe(true);
});

test("profile writes default off, enforce revision conflicts and revoke existing clients", async () => {
  const calls = fixture();
  expect(await server("status", {})).toEqual({
    allowWrite: false,
    revision: 0,
  });
  await expect(server("run", start)).rejects.toMatchObject({
    code: "permission_denied",
  });
  await expect(
    server("configure", { allowWrite: "true", expectedRevision: 0 }),
  ).rejects.toMatchObject({ code: "invalid_params" });
  expect(await enable()).toEqual({ allowWrite: true, revision: 1 });
  await expect(enable()).rejects.toMatchObject({ code: "revision_conflict" });
  await server("configure", { allowWrite: false, expectedRevision: 1 });
  await expect(
    server("run", { ...respond, answer: "Friday" }),
  ).rejects.toMatchObject({ code: "permission_denied" });
  expect(calls.every(({ method }) => method.startsWith("values."))).toBe(true);
});

test("malformed, cross-command and privileged fields fail before any host call", async () => {
  const calls = fixture();
  for (const input of [
    start,
    { code: "return 1" },
    { command: "plugin.call" },
    { command: "chats.list", limit: 21 },
    { command: "chats.list", offset: -1 },
    { command: "chats.list", archived: "true" },
    { command: "chats.overview", chatId: "c1", limit: 1 },
    { command: "messages.page", beforeTurnId: "t1" },
    { command: "messages.page", chatId: "../other" },
    JSON.parse('{"command":"chats.list","__proto__":{"allowWrite":true}}'),
  ])
    await expect(server("read", input)).rejects.toMatchObject({
      code: "invalid_params",
    });
  for (const input of [
    { ...start, command: "configure" },
    { ...start, providerId: "different" },
    { ...start, permission: "full" },
    { ...start, allowWrite: true },
    { ...start, operationId: "" },
    { ...start, text: "x".repeat(8193) },
    { ...start, text: "Select $inf.inf-control:delegate" },
    { ...start, text: "\0" },
    { ...start, script: "1" },
    respond,
    { ...respond, answer: "x", answers: {} },
    { ...respond, answers: { constructor: ["x"] } },
    { ...respond, answers: { field: [1] } },
  ])
    await expect(server("run", input)).rejects.toMatchObject({
      code: "invalid_params",
    });
  await expect(server("search", { query: "", limit: 0 })).rejects.toMatchObject(
    { code: "invalid_params" },
  );
  expect(calls).toHaveLength(0);
});

test("list filters before paging and only loads visible statuses", async () => {
  const calls = fixture();
  const input = {
    command: "chats.list",
    workspaceId: "w",
    limit: 1,
    query: "PLAN",
  };
  expect(await server("read", input)).toMatchObject({
    chats: [{ id: "c1", status: "waiting_for_input" }],
    total: 2,
    nextOffset: 1,
  });
  expect(calls).toEqual([
    { method: "chats.list", args: { workspaceId: "w" } },
    { method: "turns.last", args: { chatId: "c1" } },
  ]);
  expect(await server("read", { ...input, offset: 1 })).toMatchObject({
    chats: [{ id: "c0" }],
    nextOffset: null,
  });
  expect(await server("read", { ...input, archived: true })).toMatchObject({
    chats: [{ id: "c3" }],
    total: 1,
  });
});

test("overview projects pending input and hides private provider activity", async () => {
  fixture();
  const result = await server("read", {
    command: "chats.overview",
    chatId: "c1",
  });
  expect(result).toMatchObject({
    chat: { title: "Plan" },
    providerId: "inf.test",
    model: "selected",
    lastTurn: { id: "t1" },
    pending: {
      kind: "text",
      question: "Which date?",
      turnId: "t1",
      interactionId: "q1",
    },
  });
  expect(JSON.stringify(result)).not.toContain("private");
});

test("history passes the cursor, preserves chronology and bounds Unicode text", async () => {
  const calls = fixture({
    "messages.page": {
      turns: [{ ...turn, id: "old" }, turn],
      messages: [
        { id: "m1", role: "user", turnId: "old", text: "Hi" },
        {
          id: "m2",
          role: "assistant",
          turnId: "t1",
          text: `${"x".repeat(16383)}📅`,
        },
      ],
      hasMore: true,
    },
  });
  const result = await server("read", {
    command: "messages.page",
    chatId: "c1",
    beforeTurnId: "next",
    limit: 2,
  });
  expect(calls).toEqual([
    {
      method: "messages.page",
      args: { chatId: "c1", beforeTurnId: "next", limit: 2 },
    },
  ]);
  expect(result).toMatchObject({
    nextBeforeTurnId: "old",
    messages: [
      { text: "Hi", truncated: false },
      { text: "x".repeat(16383), truncated: true },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("private");
});

test("start pins the configured provider, read-only permission, chat position and operation ID", async () => {
  const calls = fixture({ "turns.last": { ...turn, status: "completed" } });
  await enable();
  const result = await server("run", start);
  expect(result).toMatchObject({ id: "t2", status: "running" });
  expect(JSON.stringify(result)).not.toContain("private");
  expect(calls.slice(-2)).toEqual([
    {
      method: "rpc.call",
      args: {
        plugin: "inf.conversation",
        method: "getProvider",
        params: { chatId: "c1" },
      },
    },
    {
      method: "turns.start",
      args: {
        chatId: "c1",
        text: start.text,
        permission: "read-only",
        operationId: "mcp/op-1",
        providerId: "inf.test",
        model: "selected",
        expectedChatRevision: 3,
        expectedLastTurnId: "t1",
      },
    },
  ]);
});

test("text replies require the exact waiting interaction in the specified chat", async () => {
  const calls = fixture();
  await enable();
  for (const changed of [{ chatId: "c2" }, { interactionId: "stale" }])
    await expect(
      server("run", { ...respond, ...changed, answer: "Friday" }),
    ).rejects.toMatchObject({ code: "stale_interaction" });
  await server("run", { ...respond, answer: "Friday" });
  expect(calls.filter((c) => c.method === "turns.respond")).toEqual([
    {
      method: "turns.respond",
      args: { turnId: "t1", interactionId: "q1", answer: "Friday" },
    },
  ]);
});

test("form values are encoded once for Core and cannot be replaced with plain text", async () => {
  const form = {
    ...turn,
    questions: [
      {
        id: "day",
        prompt: "Day",
        options: [{ label: "Friday", value: "fri", preview: "private" }],
      },
    ],
  };
  const calls = fixture({ "turns.last": form, "turns.get": form });
  await enable();
  const overview = await server("read", {
    command: "chats.overview",
    chatId: "c1",
  });
  expect(overview).toMatchObject({
    pending: {
      kind: "form",
      questions: [{ id: "day", options: [{ value: "fri" }] }],
    },
  });
  expect(JSON.stringify(overview)).not.toContain("private");
  await expect(
    server("run", { ...respond, answer: "Friday" }),
  ).rejects.toMatchObject({ code: "invalid_params" });
  await server("run", { ...respond, answers: { day: ["fri"] } });
  expect(calls.at(-1)).toEqual({
    method: "turns.respond",
    args: { turnId: "t1", interactionId: "q1", answer: '{"day":["fri"]}' },
  });
});

test("permission prompts stay in Inf even with writes enabled", async () => {
  const approval = {
    ...turn,
    choices: ["Decline", "Allow once"],
    question: "private action",
  };
  const calls = fixture({ "turns.get": approval, "turns.last": approval });
  await enable();
  const overview = await server("read", {
    command: "chats.overview",
    chatId: "c1",
  });
  expect(overview).toMatchObject({ pending: { kind: "review_in_inf" } });
  expect(JSON.stringify(overview)).not.toContain("private");
  await expect(
    server("run", { ...respond, answer: "Allow once" }),
  ).rejects.toMatchObject({ code: "permission_denied" });
  expect(calls.some((c) => c.method === "turns.respond")).toBe(false);
});
