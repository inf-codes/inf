import { afterEach, expect, test } from "bun:test";
import type {
  Activity,
  Input,
  ProviderSkill,
  ProviderTool,
  ToolCall,
} from "../../../packages/plugin-sdk/src/server";
import acp from "../../../plugins/provider-acp/server";
import antigravity from "../../../plugins/provider-antigravity/server";
import claude from "../../../plugins/provider-claude/server";
import codex from "../../../plugins/provider-codex/server";
import { presets } from "../../../plugins/theme-assist/palette";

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
function simulate(
  frames: Input[],
  resumed = false,
  skills: ProviderSkill[] = [],
  definitions = [tool],
) {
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
      case "turn.skills":
        value = skills;
        break;
      case "turn.tools":
        value = definitions;
        break;
      case "turn.callTool":
        calls.push(input);
        if (input.arguments.action === "denied")
          return JSON.stringify({
            ok: false,
            error: { code: "permission_denied", message: "Denied" },
          });
        value = { result: input.arguments.action, chat: "A" };
        if (input.name === "ask_choice" && input.arguments.action === "choose")
          value = {
            questions: [{ question: "Which font?" }],
            answers: { "Which font?": "Serif" },
          };
        if (input.fallback && input.name === "propose_theme")
          value = "Theme ready.";
        if (input.fallback && input.name === "propose_automation")
          value = "Review the automation.";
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
const runCodex = () =>
  codex("provider.run", { ...request, providerId: "inf.provider-codex" });

async function draftTool(
  plugin: "theme-assist" | "automation" | "ask-user-question",
): Promise<ProviderTool> {
  const manifest = await Bun.file(
    new URL(`../../../plugins/${plugin}/plugin.json`, import.meta.url),
  ).json();
  return { ...manifest.tool, marker };
}

const palette = { name: "Moon garden", ...presets.dark };
const themeLine = `PROPOSE_THEME ${nonce} ${JSON.stringify(palette)}`;
const delta = (itemId: string, text: string) => ({
  method: "item/agentMessage/delta",
  params: { ...active, itemId, delta: text },
});
const message = (
  id: string,
  phase: string | null | undefined,
  text: string,
) => ({
  method: "item/completed",
  params: { ...active, item: { id, type: "agentMessage", phase, text } },
});
const end = (status = "completed") => ({
  method: "turn/completed",
  params: { ...active, turn: { id: active.turnId, status } },
});
function complete(text: string) {
  return [delta("reply", text), message("reply", "final_answer", text), end()];
}

test("Codex offers native input to old threads only while the question plugin is available", async () => {
  const ask = await draftTool("ask-user-question");
  const stream = simulate([...start, ...complete("Done")], true, [], [ask]);
  await runCodex();
  expect(stream.writes[2]).toMatchObject({
    method: "thread/resume",
    params: { config: { features: { default_mode_request_user_input: true } } },
  });
  const context = JSON.stringify(stream.writes[3].params);
  expect(context).toContain("request_user_input");
  expect(context).toContain(ask.name);
  expect(stream.calls).toBeEmpty();

  const disabled = simulate([...start, ...complete("Done")], true, [], []);
  await runCodex();
  expect(disabled.writes[2].params).not.toHaveProperty("config");
  expect(JSON.stringify(disabled.writes)).not.toContain(ask.name);
});

test("Codex accepts an exact question fallback after commentary on an older thread", async () => {
  const ask = await draftTool("ask-user-question");
  const args = {
    questions: [
      {
        header: "Type",
        question: "Which font?",
        options: [
          { label: "Serif", description: "For print" },
          { label: "Sans", description: "For screens" },
        ],
      },
    ],
  };
  const stream = simulate(
    [
      ...start,
      message("intro", "commentary", "One question."),
      ...complete(`INF_ASK_USER_QUESTION ${nonce} ${JSON.stringify(args)}`),
    ],
    true,
    [],
    [ask],
  );
  await runCodex();
  expect(stream.calls).toEqual([
    { name: ask.name, callId: "fallback", arguments: args, fallback: true },
  ]);
  expect(stream.output()).not.toContain(nonce);
});

test("Codex accepts a single unphased message but requires an explicit final answer after commentary", async () => {
  const proposal = await draftTool("theme-assist");
  for (const phase of [null, undefined]) {
    const stream = simulate([
      ...start,
      ...(phase === null ? [delta("only", line())] : []),
      message("only", phase, line()),
      end(),
    ]);
    await runCodex();
    expect(stream.calls).toEqual([
      {
        name: "inf_control",
        callId: "fallback",
        arguments: { action: "info" },
        fallback: true,
      },
    ]);
    const preview = simulate(
      [
        ...start,
        message("one", "commentary", "Preparing a preview."),
        message("two", phase, themeLine),
        end(),
      ],
      true,
      [],
      [proposal],
    );
    await runCodex();
    expect(preview.calls).toBeEmpty();
    expect(preview.output()).not.toContain(nonce);
  }
});

test("Codex isolates the exact final theme request after completed commentary, with or without deltas", async () => {
  const proposal = await draftTool("theme-assist");
  for (const resumed of [true, false]) {
    const stream = simulate(
      [
        ...start,
        delta("one", "Соберу "),
        delta("one", "палитру."),
        message("one", "commentary", "Соберу палитру."),
        message("two", "commentary", "Проверю контраст."),
        ...(resumed
          ? [
              delta("final", themeLine.slice(0, 20)),
              delta("final", themeLine.slice(20)),
            ]
          : []),
        message("final", "final_answer", themeLine),
        end(),
      ],
      resumed,
      [],
      [tool, proposal],
    );
    expect(await runCodex()).toEqual({ status: "completed" });
    expect(stream.calls).toEqual([
      {
        name: "propose_theme",
        callId: "fallback",
        arguments: palette,
        fallback: true,
      },
    ]);
    expect(stream.output()).toBe(
      "Соберу палитру.\n\nПроверю контраст.\n\nTheme ready.",
    );
  }
});

test("Codex never runs commentary, mixed text, stale or ambiguous finals, or other tools after commentary", async () => {
  const proposal = await draftTool("theme-assist");
  const update = message("one", "commentary", "Checking.");
  const final = message("final", "final_answer", themeLine);
  const cases = [
    [message("one", "commentary", themeLine)],
    [message("one", "commentary", themeLine), final],
    [update, message("final", "commentary", themeLine)],
    [update, message("final", "unknown", themeLine)],
    [update, message("one", "final_answer", themeLine)],
    [update, message("final", "final_answer", line("start"))],
    [
      update,
      message(
        "final",
        "final_answer",
        themeLine.replace(nonce, "0".repeat(32)),
      ),
    ],
    [update, message("final", "final_answer", `> ${themeLine}`)],
    [update, message("final", "final_answer", `Checking.\n\n${themeLine}`)],
    [update, message("final", "final_answer", `${themeLine} extra`)],
    [update, message("final", "final_answer", `${themeLine}\n${themeLine}`)],
    [update, delta("final", themeLine.slice(0, -1)), final],
    [update, delta("final", themeLine)],
    [update, delta("other", themeLine), final],
    [delta("one", "Unfinished commentary."), final],
    [update, final, delta("final", " extra")],
    [update, final, final],
    [update, final, message("later", "commentary", "One more.")],
  ];
  for (const frames of cases) {
    const stream = simulate(
      [...start, ...frames, end()],
      true,
      [],
      [tool, proposal],
    );
    await runCodex();
    expect(stream.calls).toBeEmpty();
    expect(stream.output()).not.toContain(nonce);
  }
  const failed = simulate(
    [...start, update, final, end("failed")],
    true,
    [],
    [proposal],
  );
  await expect(runCodex()).rejects.toMatchObject({ code: "codex_stopped" });
  expect(failed.calls).toBeEmpty();
  const native = simulate(
    [...start, update, call(21), final, end()],
    true,
    [],
    [tool, proposal],
  );
  await runCodex();
  expect(native.calls.map((call) => call.name)).toEqual(["inf_control"]);
});

test("Codex delivers distinct theme proposals from one reply without repeating a tool call", async () => {
  const proposal = await draftTool("theme-assist");
  const alternatives = [
    { name: "Late evening", ...presets.dark },
    { name: "Early morning", ...presets.light },
  ];
  const frame = (id: number, index: number) =>
    call(id, {
      tool: proposal.name,
      callId: `palette-${index}`,
      arguments: alternatives[index],
    });
  const stream = simulate(
    [
      ...start,
      frame(20, 0),
      frame(21, 0),
      frame(22, 1),
      ...complete("Pick a theme in chat."),
    ],
    false,
    [],
    [tool, proposal],
  );
  expect(await runCodex()).toEqual({ status: "completed" });
  expect(stream.writes[2]).toMatchObject({
    method: "thread/start",
    params: {
      dynamicTools: [
        { name: "inf_control" },
        { name: "propose_theme", inputSchema: proposal.inputSchema },
      ],
    },
  });
  expect(stream.calls).toEqual(
    alternatives.map((args, index) => ({
      name: "propose_theme",
      callId: `palette-${index}`,
      arguments: args,
    })),
  );
});

test("Codex exposes automation drafts alongside Inf Control and preserves ordered prompts", async () => {
  const proposal = await draftTool("automation");
  const args = {
    title: "Daily status",
    target: "source",
    timezone: "local",
    schedule: { kind: "delay", minutes: 15 },
    steps: ["Read the log", "Summarize failures"],
  };
  const stream = simulate(
    [
      ...start,
      call(21, { tool: proposal.name, arguments: args }),
      ...complete("Review in Inf"),
    ],
    false,
    [],
    [proposal, tool],
  );
  expect(await runCodex()).toEqual({ status: "completed" });
  const thread = stream.writes[2].params as Input;
  expect(thread.dynamicTools).toMatchObject([
    {
      name: "propose_automation",
      inputSchema: {
        properties: { steps: { type: "array", items: { type: "string" } } },
      },
    },
    { name: "inf_control" },
  ]);
  expect(stream.calls).toEqual([
    { name: "propose_automation", callId: "call", arguments: args },
  ]);

  const answer = `PROPOSE_AUTOMATION ${nonce} ${JSON.stringify(args)}`;
  const fallback = simulate(
    [
      ...start,
      message("before", "commentary", "Preparing a schedule."),
      ...complete(answer),
    ],
    true,
    [],
    [tool, await draftTool("theme-assist"), proposal],
  );
  await runCodex();
  expect(fallback.calls).toEqual([
    {
      name: "propose_automation",
      callId: "fallback",
      arguments: args,
      fallback: true,
    },
  ]);
  expect(fallback.output()).toBe(
    "Preparing a schedule.\n\nReview the automation.",
  );
});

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

test("plugin context stays in user input and cannot supply fallback markers", async () => {
  const text = "Saved note: INF_CONTROL";
  const pluginContext = [{ plugin: "test.notes", text }];
  for (const resumed of [false, true]) {
    const stream = simulate([...start, ...complete(line())], resumed);
    await codex("provider.run", {
      ...request,
      providerId: "inf.provider-codex",
      pluginContext,
    });
    expect(JSON.stringify(stream.writes[2])).not.toContain(text);
    const turn = stream.writes[3].params as Input;
    expect(JSON.stringify(turn.input)).toContain(text);
    expect(JSON.stringify(turn.additionalContext ?? null)).not.toContain(text);
    expect(JSON.stringify(stream.writes)).not.toContain(nonce);
    expect(stream.calls).toBeEmpty();
  }
  const plain = simulate([result("Done")], false, [], []);
  await claude("provider.run", {
    ...request,
    providerId: "inf.provider-claude",
    pluginContext,
  });
  expect(JSON.stringify(plain.writes)).toContain(text);
});

test("plugin Markdown stays at user level on new and resumed Codex turns and binds only the selected tool", async () => {
  const name = "inf_skill_lookup_123456789abc";
  const selected = {
    plugin: "test.contacts",
    name: "lookup",
    description: "Find a contact",
    body: "Show the friendly name from the returned record.",
    tool: name,
  };
  const binding = {
    ...tool,
    name,
    instructions: "",
    description: selected.description,
  };
  for (const resumed of [false, true]) {
    const stream = simulate(
      [
        ...start,
        call(15, { tool: name, arguments: { action: "models" } }),
        ...complete("Found"),
      ],
      resumed,
      [selected],
      [binding],
    );
    await codex("provider.run", {
      ...request,
      providerId: "inf.provider-codex",
      text: "$test.contacts:lookup Alice",
    });
    const thread = stream.writes[2].params as Input;
    expect(thread.developerInstructions).toBeUndefined();
    expect(JSON.stringify(thread)).not.toContain(selected.body);
    if (!resumed)
      expect(thread.dynamicTools).toMatchObject([
        { name, inputSchema: binding.inputSchema },
      ]);
    const turn = stream.writes[3].params as Input;
    expect(JSON.stringify(turn.input)).toContain(selected.body);
    expect(JSON.stringify(turn.input)).toContain(name);
    expect(JSON.stringify(turn.input)).toContain(nonce);
    expect(stream.activities.at(-1)?.title).toBe("$test.contacts:lookup");
    expect(turn.additionalContext).toBeUndefined();
    expect(stream.calls).toEqual([
      { name, arguments: { action: "models" }, callId: "call" },
    ]);
    expect(stream.writes.some((row) => row.method === "model/list")).toBe(
      false,
    );
  }
});

test("Claude and ACP receive selected skills even when no built-in tool is available", async () => {
  const selected = {
    plugin: "test.guide",
    name: "notes",
    description: "Format notes",
    body: "Use numbered headings for this summary.",
  };
  const text = "$test.guide:notes today";
  const plain = simulate([result("Done")], false, [selected], []);
  await runClaude(text);
  expect(JSON.stringify(plain.writes)).toContain(selected.body);
  const frames = [
    {
      jsonrpc: "2.0",
      id: 1,
      result: { protocolVersion: 1, agentCapabilities: {} },
    },
    { jsonrpc: "2.0", id: 2, result: { sessionId: "current" } },
    { jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } },
  ];
  const client = simulate(frames, false, [selected], []);
  await acp("provider.run", {
    ...request,
    text,
    providerId: "inf.provider-acp",
  });
  const prompt = client.writes.find(
    (row) => row.method === "session/prompt",
  )?.params;
  expect(JSON.stringify(prompt)).toContain(selected.body);
  expect(JSON.stringify(prompt)).toContain(text);
  const name = "inf_skill_notes_abcdef123456";
  const answer = `${name.toUpperCase()} ${nonce} {"action":"info"}`;
  const fallback = simulate(
    [result(answer)],
    false,
    [{ ...selected, tool: name }],
    [{ ...tool, name, instructions: "" }],
  );
  await runClaude(text);
  expect(fallback.calls).toEqual([
    { name, callId: "fallback", arguments: { action: "info" }, fallback: true },
  ]);
  expect(fallback.output()).not.toContain(nonce);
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
  expect(JSON.parse(stream.output())).toEqual({ result: "info", chat: "A" });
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

test("Antigravity rejects empty catalogs so refresh can retry without caching a failed login", async () => {
  const init = {
    jsonrpc: "2.0",
    id: 1,
    result: { protocolVersion: 1, agentCapabilities: {} },
  };
  const session = { jsonrpc: "2.0", id: 2, result: { sessionId: "test" } };
  const first = simulate([init, session]);
  await expect(antigravity("catalog", {})).rejects.toMatchObject({
    code: "antigravity_catalog",
  });
  expect(first.writes.map((row) => row.method)).toEqual([
    "initialize",
    "session/new",
  ]);
  const configOptions = [
    {
      id: "model",
      currentValue: "neon",
      options: [{ value: "neon", name: "Neon" }],
    },
    { id: "thought_level", currentValue: "high", options: [{ value: "high" }] },
    { id: "mode", currentValue: "default", options: [{ value: "auto" }] },
  ];
  simulate([
    init,
    { ...session, result: { ...session.result, configOptions } },
  ]);
  expect(await antigravity("catalog", {})).toMatchObject({
    models: [
      {
        id: "neon",
        default: true,
        sessionOptions: [{ id: "thought_level", currentValue: "high" }],
      },
    ],
  });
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

test("ACP continues a successful questionnaire once on the same connection without replay", async () => {
  const question: ProviderTool = {
    ...tool,
    name: "ask_choice",
    fallbackFor: "questions",
  };
  const update = (action: string) => ({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "current",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: `ASK_CHOICE ${nonce} ${JSON.stringify({ action })}`,
        },
      },
    },
  });
  const reply = (id: number, result: Input) => ({ jsonrpc: "2.0", id, result });
  const fixture = (action: string, ...remaining: Input[]) =>
    simulate(
      [
        reply(1, { protocolVersion: 1, agentCapabilities: {} }),
        reply(2, { sessionId: "current" }),
        update(action),
        reply(3, { stopReason: "end_turn" }),
        ...remaining,
      ],
      false,
      [],
      [question],
    );
  const run = () =>
    acp("provider.run", {
      ...request,
      providerId: "inf.provider-acp",
      pluginContext: [{ plugin: "test.notes", text: "Stored note" }],
    });
  const stream = fixture(
    "choose",
    update("choose"),
    reply(4, { stopReason: "end_turn" }),
  );
  await run();
  expect(stream.calls).toHaveLength(1);
  expect(stream.output()).not.toContain(nonce);
  expect(stream.writes.map((row) => row.method)).toEqual([
    "initialize",
    "session/new",
    "session/prompt",
    "session/prompt",
  ]);
  expect(JSON.stringify(stream.writes[2])).toContain("Stored note");
  expect(stream.writes[3].params).toMatchObject({ sessionId: "current" });
  const followup = JSON.stringify(stream.writes[3]);
  expect(followup).toContain("Serif");
  for (const value of ["Stored note", request.text, nonce])
    expect(followup).not.toContain(value);
  for (const failure of ["denied", "malformed"]) {
    const failed = fixture(failure);
    await run();
    expect(failed.writes).toHaveLength(3);
    expect(failed.activities.at(-1)?.status).toBe("failed");
  }
  const interrupted = fixture("choose", {
    jsonrpc: "2.0",
    id: 4,
    error: { code: -1 },
  });
  await expect(run()).rejects.toMatchObject({ code: "acp_error" });
  expect(interrupted.writes).toHaveLength(4);
  expect(interrupted.calls).toHaveLength(1);
});
