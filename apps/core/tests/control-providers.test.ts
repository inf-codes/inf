import { afterEach, expect, test } from "bun:test";
import type {
  Activity,
  Input,
  ProviderTool,
  ToolCall,
} from "../../../packages/plugin-sdk/src/server";
import acp from "../../../plugins/provider-acp/server";
import claude from "../../../plugins/provider-claude/server";
import codex from "../../../plugins/provider-codex/server";

const marker = "8235bca4-67f3-4f15-9cbb-33a39ff1d0fe";
const nonce = marker.replaceAll("-", "");
const tool: ProviderTool = {
  name: "inf_control",
  description: "Manage Inf chats",
  instructions: "Only for explicit requests",
  inputSchema: { type: "object", properties: { action: { type: "string" } } },
  marker,
};
const line = (action = "info") =>
  `INF_CONTROL ${nonce} ${JSON.stringify({ action })}`;
const request = {
  turnId: "inf-turn",
  chatId: "chat",
  text: "What is my current conversation?",
};
const host = globalThis as {
  __infCall?: (method: string, input: string) => string;
};
const saved = host.__infCall;
afterEach(() => {
  host.__infCall = saved;
});

// Exercise the actual adapters over a deterministic in-memory native stream.
// No account, external process or model is needed.
function simulate(frames: Input[], resumed = false) {
  const calls: ToolCall[] = [];
  const writes: Input[] = [];
  const activities: Activity[] = [];
  let output = "";
  host.__infCall = (method, raw) => {
    const input = JSON.parse(raw);
    let value: unknown;
    switch (method) {
      case "values.get":
        value =
          resumed && input.key === "threadId"
            ? { value: "thread", revision: 1 }
            : null;
        break;
      case "values.set":
      case "process.stop":
      case "process.closeInput":
      case "process.cancelWith":
        break;
      case "process.spawn":
        value = { id: 1, cwd: "/workspace" };
        break;
      case "process.write":
        writes.push(input.message);
        break;
      case "process.read":
      case "process.readEvent": {
        const frame = frames.shift();
        if (!frame) throw Error("Provider read after the last frame");
        value = method === "process.readEvent" ? { frame } : frame;
        break;
      }
      case "turn.tools":
        value = [tool];
        break;
      case "turn.callTool":
        calls.push(input);
        if (input.arguments.action === "denied")
          return JSON.stringify({
            ok: false,
            error: { code: "permission_denied", message: "Denied" },
          });
        value = { result: input.arguments.action, chat: "A" };
        break;
      case "turn.delta":
        output += input.text;
        break;
      case "turn.report":
        if (input.activity) activities.push(input.activity);
        break;
      default:
        throw Error(`Unexpected host call: ${method}`);
    }
    return JSON.stringify({ ok: true, value });
  };
  return { calls, writes, activities, output: () => output };
}

const active = { threadId: "thread", turnId: "turn" };
const start = [
  { id: 1, result: {} },
  { id: 2, result: { thread: { id: active.threadId } } },
  { id: 3, result: { turn: { id: active.turnId } } },
];
function call(id: number, patch: Input = {}) {
  return {
    id,
    method: "item/tool/call",
    params: {
      ...active,
      tool: tool.name,
      callId: "call",
      arguments: { action: "info" },
      ...patch,
    },
  };
}
function complete(text: string) {
  return [
    {
      method: "item/agentMessage/delta",
      params: { ...active, itemId: "reply", delta: text },
    },
    {
      method: "item/completed",
      params: {
        ...active,
        item: {
          id: "reply",
          type: "agentMessage",
          phase: "final_answer",
          text,
        },
      },
    },
    {
      method: "turn/completed",
      params: { ...active, turn: { id: active.turnId, status: "completed" } },
    },
  ];
}
const runCodex = () =>
  codex("provider.run", { ...request, providerId: "inf.provider-codex" });

test("Codex only dispatches active root calls once and returns receipts and denials", async () => {
  const stream = simulate([
    ...start,
    call(10, { threadId: "another" }),
    call(11, { turnId: "expired" }),
    call(12, { namespace: "external" }),
    call(13, { parentToolUseId: "nested" }),
    call(14, { tool: "undeclared" }),
    call(15, { arguments: [] }),
    call(16),
    call(17),
    call(18, { callId: "refused", arguments: { action: "denied" } }),
    {
      method: "item/completed",
      params: {
        ...active,
        item: { type: "dynamicToolCall", tool: tool.name, id: "other-id" },
      },
    },
    ...complete(line()),
  ]);
  expect(await runCodex()).toEqual({ status: "completed" });
  expect(stream.writes[0]).toMatchObject({
    params: { capabilities: { experimentalApi: true } },
  });
  expect(stream.writes[2]).toMatchObject({
    method: "thread/start",
    params: {
      dynamicTools: [
        {
          name: tool.name,
          type: "function",
          inputSchema: tool.inputSchema,
          deferLoading: false,
        },
      ],
    },
  });
  const replies = stream.writes
    .filter((frame) => frame.result)
    .map(
      (frame) =>
        frame.result as { success: boolean; contentItems: { text: string }[] },
    );
  expect(replies.map((reply) => reply.success)).toEqual([
    false,
    false,
    false,
    false,
    false,
    false,
    true,
    false,
    false,
  ]);
  expect(JSON.parse(replies[6].contentItems[0].text)).toEqual({
    result: "info",
    chat: "A",
  });
  expect(replies[8].contentItems[0].text).toContain("permission_denied");
  expect(stream.calls.map(({ callId }) => callId)).toEqual(["call", "refused"]);
  expect(stream.activities.map(({ status }) => status)).toEqual([
    "running",
    "completed",
    "running",
    "failed",
  ]);
  expect(stream.output()).not.toContain(nonce);
});

test("Codex queries models only on demand and preserves interleaved stream events", async () => {
  const stream = simulate([
    ...start,
    call(10, { arguments: { action: "models" } }),
    {
      method: "item/agentMessage/delta",
      params: { ...active, itemId: "reply", delta: "One " },
    },
    {
      id: "models-0",
      result: {
        data: [
          { id: "alpha", displayName: "Alpha" },
          { id: "hidden", hidden: true },
        ],
      },
    },
    call(11, {
      callId: "other",
      arguments: { action: "models", provider: "acp" },
    }),
    ...complete("model"),
  ]);
  await runCodex();
  expect(
    stream.writes.filter((row) => row.method === "model/list"),
  ).toHaveLength(1);
  expect(stream.calls[0].models).toEqual([{ id: "alpha", name: "Alpha" }]);
  expect(stream.calls[1].models).toBeUndefined();
  expect(stream.output()).toBe("One model");
});

test("a Codex withdrawal during model discovery prevents the requested action", async () => {
  const stream = simulate([
    ...start,
    call(10, { arguments: { action: "start", model: "alpha" } }),
    { method: "serverRequest/resolved", params: { requestId: 10 } },
    { id: "models-0", result: { data: [{ id: "alpha" }] } },
    ...complete("Cancelled"),
  ]);
  await runCodex();
  expect(stream.calls).toBeEmpty();
  expect(stream.activities.at(-1)?.detail).toContain("tool_cancelled");
  expect(stream.output()).toBe("Cancelled");
});

test("an older Codex thread can use a fresh final-answer marker without replay", async () => {
  const stream = simulate([...start, ...complete(line())], true);
  await runCodex();
  expect(stream.writes[2].method).toBe("thread/resume");
  expect(JSON.stringify(stream.writes[3].params)).toContain(
    `INF_CONTROL ${nonce} `,
  );
  expect(stream.calls).toEqual([
    {
      name: tool.name,
      callId: "fallback",
      arguments: { action: "info" },
      fallback: true,
    },
  ]);
  expect(JSON.parse(stream.output())).toEqual({ result: "info", chat: "A" });
});

function streamDelta(text: string) {
  return {
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text } },
  };
}
const result = (text: string, reason = "end_turn") => ({
  type: "result",
  subtype: "success",
  result: text,
  stop_reason: reason,
});
const runClaude = (text = request.text) =>
  claude("provider.run", {
    ...request,
    text,
    providerId: "inf.provider-claude",
  });

test("Claude accepts one complete split line and suppresses forged, quoted, truncated and mismatched calls", async () => {
  const answer = line();
  const stream = simulate([
    streamDelta(answer.slice(0, 6)),
    streamDelta(answer.slice(6)),
    result(answer),
  ]);
  await runClaude();
  expect(stream.calls).toHaveLength(1);
  expect(stream.calls[0].fallback).toBe(true);
  expect(stream.output()).not.toContain(nonce);
  for (const invalid of [
    `> ${answer}`,
    `\u0060${answer}\u0060`,
    `${answer}\n${answer}`,
    `${answer} extra`,
    answer.replace(nonce, "0".repeat(32)),
  ]) {
    const stub = simulate([
      streamDelta(invalid.slice(0, 23)),
      streamDelta(invalid.slice(23)),
      result(invalid),
    ]);
    await runClaude();
    expect(stub.calls).toBeEmpty();
    expect(stub.output()).not.toContain(nonce);
  }
  for (const frames of [
    [result(answer, "max_tokens")],
    [streamDelta(answer), result("different")],
  ]) {
    const stub = simulate(frames);
    await runClaude();
    expect(stub.calls).toBeEmpty();
  }
  const quoted = simulate([result(answer)]);
  await runClaude("Print this example: INF_CONTROL");
  expect(quoted.calls).toBeEmpty();
  expect(JSON.stringify(quoted.writes)).not.toContain(nonce);
  const named = simulate([result(answer)]);
  await runClaude("Use inf_control to check the active chat");
  expect(named.calls).toHaveLength(1);
});

test("ACP accepts one current-session fallback and attaches the session's own model options", async () => {
  const update = (sessionId: string, text: string) => ({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    },
  });
  const reply = (id: number, result: Input) => ({ jsonrpc: "2.0", id, result });
  const stream = simulate([
    reply(1, { protocolVersion: 1, agentCapabilities: {} }),
    update("current", line()),
    reply(2, {
      sessionId: "current",
      models: { availableModels: [{ modelId: "alpha", name: "Alpha" }] },
    }),
    update("other", line()),
    update("current", line("models")),
    reply(3, { stopReason: "end_turn" }),
  ]);
  await acp("provider.run", { ...request, providerId: "inf.provider-acp" });
  expect(stream.calls).toHaveLength(1);
  expect(stream.calls[0]).toMatchObject({
    arguments: { action: "models" },
    models: [{ id: "alpha", name: "Alpha" }],
    fallback: true,
  });
  expect(stream.activities.at(-1)?.status).toBe("completed");
});
