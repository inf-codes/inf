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
import freehand from "../../../plugins/provider-freehand/server";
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
  values = new Map<string, { value: unknown; revision: number }>(),
) {
  const calls: ToolCall[] = [];
  const writes: Input[] = [];
  const activities: Activity[] = [];
  const reports: Input[] = [];
  let output = "";
  host.__infCall = (method, raw) => {
    const input = JSON.parse(raw);
    let value: unknown;
    switch (method) {
      case "values.get":
        value =
          resumed && input.key === "threadId"
            ? { value: "thread", revision: 1 }
            : (values.get(input.key) ?? null);
        break;
      case "values.set": {
        const revision = (values.get(input.key)?.revision ?? 0) + 1;
        const entry = { value: input.value, revision };
        values.set(input.key, entry);
        value = entry;
        break;
      }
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
        reports.push(input);
        if (input.activity) activities.push(input.activity);
        break;
      default:
        throw Error(`Unexpected host call: ${method}`);
    }
    return JSON.stringify({ ok: true, value });
  };
  return { calls, writes, activities, reports, output: () => output };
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

test("Codex extends only implicit SSE timeouts for the selected custom endpoint", async () => {
  const { binaries } = await Bun.file(
    new URL("../../../plugins/provider-codex/plugin.json", import.meta.url),
  ).json();
  const endpoint = {
    wire_api: "responses",
    base_url: "http://localhost:42",
    experimental_bearer_token: "do-not-copy",
  };
  const check = async (id: string, resumed: boolean, timeout?: number) => {
    const config = {
      model_provider: id,
      model_providers: {
        other: endpoint,
        local: { ...endpoint, stream_idle_timeout_ms: timeout ?? null },
      },
    };
    const stream = simulate(
      [
        { id: 1, result: { codexHome: "/local" } },
        {
          id: "config-inf-turn",
          result: { config, layers: [{ version: "sha256:" + "a".repeat(64) }] },
        },
        ...start.slice(1),
        ...complete("Done"),
      ],
      resumed,
    );
    await runCodex();
    expect(JSON.stringify(stream.writes)).not.toContain("do-not-copy");
    const opened = stream.writes[3];
    expect(opened.method).toBe(resumed ? "thread/resume" : "thread/start");
    return (opened.params as Input).config;
  };
  for (const resumed of [false, true]) {
    expect(await check("openai", resumed)).toBeUndefined();
    expect(await check("local", resumed, 12000)).toBeUndefined();
    expect(await check("local", resumed)).toEqual({
      model_providers: {
        local: {
          stream_idle_timeout_ms: binaries.codex.operations.session.timeoutMs,
        },
      },
    });
  }
});

test("Codex enables the question RPC only when its plugin is active and missing from the thread", async () => {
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

  const registered = simulate(
    [...start, ...complete("Done")],
    true,
    [],
    [ask],
    new Map([
      [
        "dynamicTools",
        { revision: 1, value: { threadId: "thread", names: [ask.name] } },
      ],
    ]),
  );
  await runCodex();
  expect(registered.writes[2].params).not.toHaveProperty("config");
  expect(JSON.stringify(registered.writes[3].params)).not.toContain(
    "default_mode_request_user_input",
  );
  expect(JSON.stringify(registered.writes[3].params)).not.toContain(nonce);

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

test("Codex keeps instructions stable across rotating legacy fallback markers", async () => {
  const context = async (value: string) => {
    const stream = simulate(
      [...start, ...complete("Done")],
      true,
      [],
      [{ ...tool, marker: value }],
    );
    await runCodex();
    return (stream.writes[3].params as Input).additionalContext as Record<
      string,
      { value: string }
    >;
  };
  const first = await context(marker);
  const next = await context("c2d0805c-17c5-4486-acf0-b7dc521b5160");
  expect(next.inf_tools).toEqual(first.inf_tools);
  expect(next.inf_tools.value).toContain(JSON.stringify(tool.inputSchema));
  expect(first.inf_tools.value).not.toContain(nonce);
  expect(first.inf_prefixes.value).toContain(`INF_CONTROL ${nonce} `);
  expect(next.inf_prefixes.value).not.toContain(nonce);
  expect(next.inf_prefixes.value).not.toContain(tool.instructions);
});

test("Codex Automatic clears sticky effort and respects profile and Plan defaults", async () => {
  const check = async (
    config: Input,
    plan = false,
    effort?: string,
    preset?: string,
  ) => {
    const stream = simulate(
      [
        { id: 1, result: { codexHome: "/local" } },
        {
          id: "config-inf-turn",
          result: { config, layers: [{ version: "sha256:" + "a".repeat(64) }] },
        },
        ...(preset
          ? [
              {
                id: "modes-inf-turn",
                result: { data: [{ mode: "plan", reasoning_effort: preset }] },
              },
            ]
          : []),
        {
          id: 2,
          result: {
            thread: { id: active.threadId },
            model: "test",
            reasoningEffort: "high",
          },
        },
        start[2],
        ...complete("Done"),
      ],
      true,
    );
    await codex("provider.run", {
      ...request,
      providerId: "inf.provider-codex",
      promptMode: plan ? "plan" : undefined,
      effort,
    });
    expect(stream.writes.at(-1)?.method).toBe("turn/start");
    return stream.writes.at(-1)?.params as Input;
  };
  const profile = { model_reasoning_effort: "low" };
  expect((await check(profile)).effort).toBe("low");
  expect(await check({ model_reasoning_effort: null })).toMatchObject({
    collaborationMode: {
      mode: "default",
      settings: { reasoning_effort: null },
    },
  });
  const config = { ...profile, plan_mode_reasoning_effort: "max" };
  expect(await check(config, true)).toMatchObject({
    collaborationMode: { mode: "plan", settings: { reasoning_effort: "max" } },
  });
  expect(await check(config, true, "xhigh")).toMatchObject({
    collaborationMode: { settings: { reasoning_effort: "xhigh" } },
  });
  expect(
    await check(
      { plan_mode_reasoning_effort: null },
      true,
      undefined,
      "medium",
    ),
  ).toMatchObject({
    collaborationMode: { settings: { reasoning_effort: "medium" } },
  });
});

test("Codex maps Fast to priority, keeps the known effort in Plan and explicitly exits Plan", async () => {
  for (const [serviceTier, expected] of [
    ["fast", "priority"],
    ["priority", "priority"],
    ["default", "default"],
    ["ultrafast", "ultrafast"],
    [undefined, undefined],
  ]) {
    const plan = serviceTier === "fast";
    const stream = simulate(
      [
        start[0],
        {
          id: 2,
          result: {
            thread: { id: active.threadId },
            model: "test",
            reasoningEffort: "ultra",
            collaborationMode: { mode: plan ? "default" : "plan" },
          },
        },
        start[2],
        ...complete("Done"),
      ],
      true,
      [],
      [],
    );
    await codex("provider.run", {
      ...request,
      providerId: "inf.provider-codex",
      serviceTier,
      promptMode: plan ? "plan" : undefined,
    });
    const params = stream.writes[3].params as Input;
    expect(params.serviceTierForTurn).toBe(expected);
    expect(params.collaborationMode).toEqual({
      mode: plan ? "plan" : "default",
      settings: {
        model: "test",
        reasoning_effort: "ultra",
        developer_instructions: null,
      },
    });
  }
});

function streamDelta(text: string) {
  return {
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text } },
  };
}
test("manual Codex compaction accepts early start events and never submits a user prompt or a tool", async () => {
  const command = () =>
    codex("provider.run", {
      ...request,
      providerId: "inf.provider-codex",
      text: "/compact ",
    });
  const stream = simulate(
    [
      ...start.slice(0, 2),
      {
        method: "turn/started",
        params: { threadId: "foreign", turn: { id: "unrelated" } },
      },
      {
        method: "turn/started",
        params: { threadId: "thread", turn: { id: "turn" } },
      },
      { id: 3, result: {} },
      call(99),
      ...complete("private summary"),
    ],
    true,
  );
  expect(await command()).toEqual({ status: "completed" });
  expect(stream.writes[3]).toMatchObject({
    method: "thread/compact/start",
    params: { threadId: "thread" },
  });
  expect(stream.writes[4]).toMatchObject({
    id: 99,
    result: { success: false },
  });
  expect(stream.calls).toBeEmpty();
  expect(stream.output()).toBe("");
  expect(
    stream.writes.some((frame) => frame.method === "turn/start"),
  ).toBeFalse();
  const empty = simulate([]);
  await expect(command()).rejects.toMatchObject({ code: "invalid_params" });
  expect(empty.writes).toBeEmpty();
  const failed = simulate(
    [...start.slice(0, 2), { id: 3, error: { code: -32601 } }],
    true,
  );
  await expect(command()).rejects.toMatchObject({ code: "codex_error" });
  expect(failed.writes).toHaveLength(4);
});

test("Codex reports current window occupancy across compaction, ignoring stale or cumulative counters", async () => {
  const usage = (
    totalTokens: number,
    modelContextWindow: number | null,
    turnId = active.turnId,
  ) => ({
    method: "thread/tokenUsage/updated",
    params: {
      ...active,
      turnId,
      tokenUsage: {
        modelContextWindow,
        total: { totalTokens: 9999999 },
        last: { totalTokens, inputTokens: totalTokens - 15, outputTokens: 15 },
      },
    },
  });
  const stream = simulate([
    ...start,
    usage(45000, 64000),
    {
      method: "item/completed",
      params: { ...active, item: { id: "compact", type: "contextCompaction" } },
    },
    usage(6030, 256000),
    usage(87543, 128000, "previous"),
    usage(-1, 120000),
    ...complete("Done"),
  ]);
  await runCodex();
  expect(stream.reports.flatMap((r) => (r.usage ? [r.usage] : []))).toEqual([
    { used: 45000, limit: 64000, input: 44985, output: 15 },
    { used: 6030, limit: 256000, input: 6015, output: 15 },
  ]);
  expect(stream.activities.at(-1)).toMatchObject({
    kind: "Context",
    title: "Compact context",
  });
  const unknown = simulate([...start, usage(90, null), ...complete("Done")]);
  await runCodex();
  expect(unknown.reports.find((r) => r.usage)?.usage).toMatchObject({
    used: 90,
    limit: 0,
  });
});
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

test("Codex and Claude allow pre-output retries but never join interrupted answers", async () => {
  const interrupted = (turnId = active.turnId) => ({
    method: "error",
    params: {
      ...active,
      turnId,
      willRetry: true,
      error: { codexErrorInfo: { responseStreamDisconnected: {} } },
    },
  });
  const before = simulate([
    ...start,
    interrupted(),
    delta("reply", "OK"),
    interrupted("earlier"),
    message("reply", "final_answer", "OK"),
    end(),
  ]);
  await runCodex();
  expect(before.output()).toBe("OK");
  const broken = simulate([
    ...start,
    delta("reply", "Part"),
    interrupted(),
    ...complete("Part two"),
  ]);
  const failure = { code: "response_interrupted" };
  await expect(runCodex()).rejects.toMatchObject(failure);
  expect(broken.writes.at(-1)).toMatchObject({
    method: "turn/interrupt",
    params: active,
  });
  expect(broken.output()).toBe("Part");
  const retry = { type: "system", subtype: "api_retry" };
  const ready = simulate([retry, streamDelta("OK"), result("OK")]);
  await runClaude();
  expect(ready.output()).toBe("OK");
  const partial = simulate([
    streamDelta(line().slice(0, 15)),
    retry,
    result(line()),
  ]);
  await expect(runClaude()).rejects.toMatchObject(failure);
  expect(partial.calls).toBeEmpty();
  expect(partial.output()).toBe("");
});

test("Claude counts cached input once and takes the active model's last window", async () => {
  const start = (input_tokens: number) => ({
    type: "stream_event",
    event: {
      type: "message_start",
      message: {
        model: "current",
        usage: {
          input_tokens,
          cache_creation_input_tokens: 10,
          cache_read_input_tokens: 586,
          output_tokens: 1,
        },
      },
    },
  });
  const stream = simulate([
    { type: "system", subtype: "init", model: "previous" },
    start(35000),
    start(250),
    { ...start(5000), parent_tool_use_id: "child" },
    {
      type: "stream_event",
      event: {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 4 },
      },
    },
    {
      ...result("Done"),
      num_turns: 2,
      usage: { input_tokens: 35250, output_tokens: 45 },
      modelUsage: {
        previous: { contextWindow: 200000 },
        current: { contextWindow: 1000000, inputTokens: 35250 },
      },
    },
  ]);
  await runClaude();
  expect(stream.reports).toEqual([
    {
      model: "current",
      usage: { input: 846, output: 4, used: 850, limit: 1000000 },
    },
  ]);
  expect(stream.output()).toBe("Done");
  const single = simulate([
    {
      ...result("Done"),
      modelUsage: {
        small: {
          inputTokens: 300,
          cacheReadInputTokens: 100,
          outputTokens: 10,
          contextWindow: 64000,
        },
      },
    },
  ]);
  await runClaude();
  expect(single.reports[0]?.usage).toEqual({
    input: 400,
    output: 10,
    used: 410,
    limit: 64000,
  });
  const unknown = simulate([
    { ...result("Done"), usage: { input_tokens: 500, output_tokens: 2 } },
  ]);
  await runClaude();
  expect(unknown.reports[0]?.usage).toEqual({
    input: 500,
    output: 2,
    used: 502,
    limit: 0,
  });
  const invalid = simulate([
    { ...result("Done"), usage: { input_tokens: -100, output_tokens: 2 } },
  ]);
  await runClaude();
  expect(invalid.reports).toBeEmpty();
});

test("text tool instructions share the fallback rule and preserve schema constraints", async () => {
  const raw = { type: "string", pattern: "^abc" };
  const closed = {
    type: "object",
    additionalProperties: false,
    required: ["name", "count"],
    properties: {
      name: {
        type: "string",
        enum: ["A", "B"],
        maxLength: 4,
        description: "Label",
      },
      count: { type: "integer", minimum: 1 },
      items: { type: "array", items: { type: "boolean" } },
      advanced: raw,
    },
  };
  const stream = simulate(
    [result("Done")],
    false,
    [],
    [
      { ...tool, inputSchema: closed },
      {
        ...tool,
        name: "test_helper",
        marker: "e072a8b6-582b-482f-a459-034aa3c66891",
      },
    ],
  );
  await runClaude();
  const message = stream.writes[0].message as { content: { text: string }[] };
  const text = message.content[0].text;
  expect(message.content[0]).toMatchObject({
    cache_control: { type: "ephemeral" },
  });
  expect(text).not.toContain(nonce);
  expect(text).not.toContain(request.text);
  expect(text.split("Only if the native tool is missing")).toHaveLength(2);
  expect(text).toContain('name: "A"|"B" (max 4 chars) (Label)');
  expect(text).toContain("count: integer >= 1");
  expect(text).toContain("items?: Array<boolean>");
  expect(text).toContain(JSON.stringify(raw));
  expect(text).toContain(JSON.stringify(tool.inputSchema));
  expect(message.content.at(-1)?.text).toContain(nonce);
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
    expect(JSON.stringify(turn.input).includes(nonce)).toBe(resumed);
    expect(
      JSON.stringify(turn.input).includes("Only if the native tool is missing"),
    ).toBe(resumed);
    expect(stream.activities.at(-1)?.title).toBe("$test.contacts:lookup");
    expect(turn.additionalContext).toEqual({});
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

const rpcResult = (id: number, result: Input) => ({
  jsonrpc: "2.0",
  id,
  result,
});
const initializeAgent = (agentCapabilities: Input) =>
  rpcResult(1, { protocolVersion: 1, agentCapabilities });
const acpUsage = (used: number, size: number, sessionId = "active") => ({
  jsonrpc: "2.0",
  method: "session/update",
  params: { sessionId, update: { sessionUpdate: "usage_update", used, size } },
});

test("ACP Automatic undoes only Inf's own sticky settings for the same model", async () => {
  const values = new Map();
  const run = async (
    current: string,
    selected: string | undefined,
    expected: string | undefined,
    model = "gemini",
  ) => {
    const stream = simulate(
      [
        initializeAgent({ sessionCapabilities: { resume: {} } }),
        rpcResult(2, {
          sessionId: "active",
          models: { currentModelId: model },
          configOptions: [
            {
              id: "thought_level",
              currentValue: current,
              options: ["low", "medium", "high"].map((value) => ({ value })),
            },
          ],
        }),
        ...(expected ? [rpcResult(3, {})] : []),
        rpcResult(expected ? 4 : 3, { stopReason: "end_turn" }),
      ],
      false,
      [],
      [],
      values,
    );
    await antigravity("provider.run", {
      ...request,
      providerId: "inf.provider-antigravity",
      sessionOptions: selected ? { thought_level: selected } : {},
    });
    const writes = stream.writes.filter(
      (row) => row.method === "session/set_config_option",
    );
    expect(writes.map((row) => row.params)).toEqual(
      expected
        ? [{ sessionId: "active", configId: "thought_level", value: expected }]
        : [],
    );
    expect(stream.writes.at(-1)?.method).toBe("session/prompt");
  };
  await run("low", "high", "high");
  await run("high", "high", undefined);
  await run("high", "medium", "medium");
  await run("medium", undefined, "low");
  await run("low", "high", "high");
  await run("medium", undefined, undefined);
  await run("medium", "high", "high");
  await run("high", undefined, undefined, "another-model");
});

test("Antigravity resumes without replay, renews prefixes and restores policy after compaction", async () => {
  const values = new Map();
  const init = initializeAgent({
    loadSession: true,
    sessionCapabilities: { resume: {} },
  });
  const run = async (
    before: Input[],
    during: Input[],
    current: ProviderTool,
    model = "gemini",
  ) => {
    const stream = simulate(
      [
        init,
        ...before,
        rpcResult(2, {
          sessionId: "active",
          models: { currentModelId: model },
        }),
        ...during,
        rpcResult(3, { stopReason: "end_turn" }),
      ],
      false,
      [],
      [current],
      values,
    );
    await antigravity("provider.run", {
      ...request,
      providerId: "inf.provider-antigravity",
      model,
      history: [{ role: "user", text: "fork transcript" }],
      pluginContext: [{ plugin: "test.notes", text: "private reference" }],
    });
    expect(stream.writes[2].method).toBe("session/prompt");
    const text = JSON.stringify(stream.writes[2].params);
    expect(text).toContain(request.text);
    expect(text).toContain("private reference");
    return {
      text,
      setup: stream.writes[1],
      usage: stream.reports.flatMap((r) => (r.usage ? [r.usage] : [])),
    };
  };
  const first = await run([], [acpUsage(90000, 128000)], tool);
  expect(first.setup.method).toBe("session/new");
  expect(first.text).toContain("fork transcript");
  expect(first.text).toContain("Arguments for inf_control");
  expect(first.text).toContain(nonce);
  const fresh = { ...tool, marker: "e072a8b6-582b-482f-a459-034aa3c66891" };
  const second = await run(
    [acpUsage(90000, 128000)],
    [
      acpUsage(90000, 128000),
      acpUsage(1, 2, "foreign"),
      acpUsage(-1, 2000),
      acpUsage(20000, 128000),
    ],
    fresh,
  );
  expect(second.setup).toMatchObject({
    method: "session/resume",
    params: { sessionId: "active", cwd: "/workspace", mcpServers: [] },
  });
  expect(second.text).not.toContain("fork transcript");
  expect(second.text).not.toContain("Arguments for inf_control");
  expect(second.text).not.toContain(nonce);
  expect(second.text).toContain(fresh.marker.replaceAll("-", ""));
  expect(second.usage).toEqual([
    { used: 90000, limit: 128000 },
    { used: 20000, limit: 128000 },
  ]);
  const third = await run([], [acpUsage(22000, 128000)], tool);
  expect(third.text).toContain("Arguments for inf_control");
  const fourth = await run([acpUsage(2190, 64000)], [], fresh);
  expect(fourth.usage).toEqual([{ used: 2190, limit: 64000 }]);
  expect(fourth.text).toContain("Arguments for inf_control");
  const changed = await run([], [], {
    ...tool,
    instructions: "Updated instructions",
  });
  expect(changed.text).toContain("Updated instructions");
  const model = await run(
    [],
    [],
    { ...tool, instructions: "Updated instructions" },
    "other",
  );
  expect(model.text).toContain("Updated instructions");
  const saved = JSON.stringify([...values.values()]);
  for (const secret of [
    nonce,
    request.text,
    "private reference",
    "fork transcript",
  ])
    expect(saved).not.toContain(secret);
});

test("Freehand reuses confirmed notes but keeps delegate instructions per selection", async () => {
  const values = new Map();
  const run = async (selected: boolean) => {
    const skill = {
      plugin: "inf.inf-control",
      name: "delegate",
      description: "Assign work",
      body: "Delegate within the current chat.",
    };
    const stream = simulate(
      [
        initializeAgent({ sessionCapabilities: { resume: {} } }),
        rpcResult(2, { sessionId: "active" }),
        rpcResult(3, { stopReason: "end_turn" }),
      ],
      false,
      selected ? [skill] : [],
      [tool],
      values,
    );
    await freehand("provider.run", {
      ...request,
      providerId: "inf.provider-freehand",
      permission: "full",
      pluginContext: [
        {
          plugin: "test.notes",
          text: "private version",
          revision: "a".repeat(64),
        },
      ],
    });
    const saved = JSON.stringify([...values.values()]);
    for (const secret of [
      "private version",
      skill.body,
      tool.instructions,
      nonce,
    ])
      expect(saved).not.toContain(secret);
    const prompt = JSON.stringify(stream.writes.at(-1)?.params);
    expect(prompt.includes(skill.body)).toBe(selected);
    expect(prompt.includes(tool.instructions)).toBe(selected);
    return prompt;
  };
  expect(await run(true)).toContain("private version");
  expect(await run(true)).not.toContain("private version");
  expect(await run(false)).toContain("latest quoted data");
});

test("ACP refreshes quoted notes on reduction or uncertain delivery, including a reverted edit", async () => {
  const values = new Map();
  const run = async (version: string, used: number, failed = false) => {
    const stream = simulate(
      [
        initializeAgent({ loadSession: true }),
        acpUsage(used, 128000),
        rpcResult(2, { sessionId: "active" }),
        rpcResult(3, { stopReason: failed ? "cancelled" : "end_turn" }),
      ],
      false,
      [],
      [tool],
      values,
    );
    const call = acp("provider.run", {
      ...request,
      providerId: "inf.provider-acp",
      pluginContext: version
        ? [
            {
              plugin: "test.notes",
              text: "private version " + version,
              revision: version.repeat(64),
            },
          ]
        : [],
    });
    if (failed)
      await expect(call).rejects.toMatchObject({ code: "acp_stopped" });
    else await call;
    expect(stream.writes).toHaveLength(3);
    expect(JSON.stringify([...values.values()])).not.toContain(
      "private version",
    );
    return JSON.stringify(stream.writes[2].params);
  };
  expect(await run("a", 90000)).toContain("private version a");
  const unchanged = await run("a", 91000);
  expect(unchanged).toContain("latest quoted data from test.notes");
  expect(unchanged).not.toContain("private version");
  expect(await run("a", 1000)).toContain("private version a");
  expect(await run("b", 2000, true)).toContain("private version b");
  expect(await run("a", 3000)).toContain("private version a");
  expect(await run("", 4000)).not.toContain("test.notes");
  expect(await run("a", 5000)).toContain("private version a");
});

test("ACP sends an advertised compact command alone and renews tool guidance afterwards", async () => {
  const values = new Map();
  const run = async (text: string, advertised: boolean) => {
    const stream = simulate(
      [
        initializeAgent({ sessionCapabilities: { resume: {} } }),
        {
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: advertised ? "active" : "another",
            update: {
              sessionUpdate: "available_commands_update",
              availableCommands: [{ name: "compact" }],
            },
          },
        },
        rpcResult(2, { sessionId: "active" }),
        ...(advertised
          ? [
              {
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: "active",
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: line() },
                  },
                },
              },
            ]
          : []),
        rpcResult(3, { stopReason: "end_turn" }),
      ],
      false,
      [],
      [tool],
      values,
    );
    await acp("provider.run", {
      ...request,
      text,
      providerId: "inf.provider-acp",
      pluginContext: [{ plugin: "test.notes", text: "note" }],
    });
    expect(stream.calls).toBeEmpty();
    expect(stream.writes).toHaveLength(3);
    return (stream.writes[2].params as Input).prompt;
  };
  expect(JSON.stringify(await run("First", false))).toContain(
    "Arguments for inf_control",
  );
  expect(JSON.stringify(await run("/compact", false))).toContain("note");
  expect(await run("/compact ", true)).toEqual([
    { type: "text", text: "/compact" },
  ]);
  expect(JSON.stringify(await run("Next", false))).toContain(
    "Arguments for inf_control",
  );
});

test("ACP honors resume-only, load-only and stateless agents without retrying ambiguous calls", async () => {
  const resume = { sessionCapabilities: { resume: {} } };
  const load = { loadSession: true };
  const saved = () =>
    new Map([["acpSessionId", { value: "active", revision: 1 }]]);
  const run = () =>
    acp("provider.run", { ...request, providerId: "inf.provider-acp" });
  for (const [capabilities, method] of [
    [resume, "session/resume"],
    [load, "session/load"],
    [{}, "session/new"],
    [{ ...load, sessionCapabilities: { resume: false } }, "session/load"],
  ] as const) {
    const stream = simulate(
      [
        initializeAgent(capabilities),
        rpcResult(2, {
          sessionId: method === "session/new" ? "new" : "active",
        }),
        rpcResult(3, { stopReason: "end_turn" }),
      ],
      false,
      [],
      [tool],
      saved(),
    );
    await run();
    expect(stream.writes.map((row) => row.method)).toEqual([
      "initialize",
      method,
      "session/prompt",
    ]);
  }
  const both = initializeAgent({ ...resume, ...load });
  const missing = { jsonrpc: "2.0", id: 2, error: { code: -32601 } };
  const fallback = simulate(
    [both, missing, rpcResult(3, {}), rpcResult(4, { stopReason: "end_turn" })],
    false,
    [],
    [],
    saved(),
  );
  await run();
  expect(fallback.writes.map((row) => row.method)).toEqual([
    "initialize",
    "session/resume",
    "session/load",
    "session/prompt",
  ]);
  for (const failure of [
    rpcResult(2, { sessionId: "foreign" }),
    { ...missing, error: { code: -32000 } },
  ]) {
    const broken = simulate([both, failure], false, [], [], saved());
    await expect(run()).rejects.toThrow();
    expect(broken.writes.map((row) => row.method)).toEqual([
      "initialize",
      "session/resume",
    ]);
  }
  const values = saved();
  const failed = simulate(
    [both, rpcResult(2, {}), { ...missing, id: 3 }],
    false,
    [],
    [tool],
    values,
  );
  await expect(run()).rejects.toMatchObject({ code: "acp_error" });
  expect(values.has("acpToolPolicy")).toBeFalse();
  expect(failed.writes.map((row) => row.method)).toEqual([
    "initialize",
    "session/resume",
    "session/prompt",
  ]);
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
