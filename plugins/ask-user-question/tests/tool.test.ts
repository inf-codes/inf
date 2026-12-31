import { afterEach, expect, test } from "bun:test";
import { createAcp } from "@inf.codes/plugin-sdk/acp";
import {
  definePlugin,
  type Input,
  type Json,
} from "@inf.codes/plugin-sdk/server";
import manifest from "../plugin.json";
import { form } from "../questions";
import run from "../server";

const storage = {
  header: "Storage",
  question: "Where should drafts live?",
  options: [
    {
      label: "Device",
      description: "Works offline.",
      preview: "  local/\n  drafts/  ",
    },
    { label: "Cloud", description: "Sync across devices.", preview: "  " },
  ],
};
const extras = {
  header: "Extras",
  question: "Which extras should we include?",
  multiSelect: true,
  options: [
    { label: "Search", description: "Find drafts.", preview: "ignored" },
    { label: "Tags", description: "Group drafts." },
  ],
};

const host = globalThis as {
  __infCall?: (method: string, raw: string) => string;
};
const original = host.__infCall;
afterEach(() => {
  host.__infCall = original;
});

function bridge(answers: unknown, error?: string) {
  const calls: unknown[] = [];
  host.__infCall = (method, raw) => {
    if (method !== "turn.ask") throw Error(`Unexpected call to ${method}`);
    calls.push(JSON.parse(raw));
    return JSON.stringify(
      error
        ? { ok: false, error: { code: error, message: "Form closed" } }
        : { ok: true, value: answers },
    );
  };
  return calls;
}

function call(args: Input, fallback = false) {
  return run("tool.run", {
    chatId: "chat",
    turnId: "turn",
    callId: "call",
    providerId: "fixture.provider",
    arguments: args,
    fallback,
  });
}

test("registers one optional, permission-scoped fallback for providers without native questions", () => {
  expect(manifest).toMatchObject({
    id: "inf.ask-user-question",
    version: "1.0.0",
    optional: true,
    methods: ["tool.run"],
    permissions: ["turn.ask"],
    tool: {
      name: "inf_ask_user_question",
      fallbackFor: "questions",
      inputSchema: {
        additionalProperties: false,
        required: ["questions"],
        properties: { questions: { type: "array" } },
      },
    },
  });
});

test("one native form returns all labels, selected previews and custom notes to the calling provider", async () => {
  const calls = bridge({
    q0: ["Device"],
    q1: ["Tags", "Search", " Include archives "],
  });
  const result = await call({ questions: [storage, extras] });
  const preview = "local/\n  drafts/";
  const options = [
    { label: "Device", description: "Works offline.", preview },
    { label: "Cloud", description: "Sync across devices." },
  ];
  const multi = [
    { label: "Search", description: "Find drafts." },
    { label: "Tags", description: "Group drafts." },
  ];
  expect(calls).toEqual([
    {
      question: "2 questions",
      questions: [storage, extras].map((q, i) => ({
        id: `q${i}`,
        prompt: q.question,
        shortLabel: q.header,
        multiSelect: i === 1,
        allowFreeText: true,
        required: true,
        options: (i ? multi : options).map((o) => ({
          ...o,
          value: o.label,
        })),
      })),
    },
  ]);
  expect(result).toEqual({
    questions: [
      { ...storage, multiSelect: false, options },
      { ...extras, options: multi },
    ],
    answers: {
      [storage.question]: "Device",
      [extras.question]: "Tags, Search; Include archives",
    },
    annotations: {
      [storage.question]: { preview },
      [extras.question]: { notes: "Include archives" },
    },
  });
});

test("fallback calls preserve a lone custom response and never echo an unselected preview", async () => {
  const calls = bridge({ q0: ["q0o0"] });
  const result = await call({ questions: [storage] }, true);
  expect(calls).toMatchObject([{ question: "Storage" }]);
  expect(result).toMatchObject({
    answers: { [storage.question]: "q0o0" },
    response: "q0o0",
  });
  expect(result).not.toHaveProperty("annotations");
});

test("ten questions with four options each retain distinct prompt keys and ordered answers", async () => {
  const questions = Array.from({ length: 10 }, (_, i) => ({
    ...extras,
    question: ["__proto__", "constructor"][i] ?? `Question ${i}?`,
    options: [...extras.options, ...storage.options],
  }));
  const calls = bridge(
    Object.fromEntries(questions.map((_, i) => [`q${i}`, ["Cloud"]])),
  );
  const result = await call({ questions });
  const wire = JSON.parse(JSON.stringify(result));
  expect(calls).toMatchObject([{ question: "10 questions" }]);
  expect(wire.answers).toEqual(
    Object.fromEntries(questions.map((q) => [q.question, "Cloud"])),
  );
  expect(wire).not.toHaveProperty("response");
  expect(wire).not.toHaveProperty("annotations");
});

test("rejects malformed, ambiguous or forged requests before asking anyone", async () => {
  const calls = bridge({});
  const invalid = [
    { questions: [storage], turnId: "another" },
    { questions: [] },
    { questions: Array(11).fill(storage) },
    { questions: [null] },
    { questions: [storage, { ...extras, question: ` ${storage.question}` }] },
    ...[
      { id: "forged" },
      { question: "\t" },
      { header: " " },
      { multiSelect: "yes" },
      { options: [] },
      { options: [storage.options[0]] },
      { options: Array(5).fill(storage.options[0]) },
      ...[
        { value: "forged" },
        { label: " " },
        { label: " Device " },
        { label: "界".repeat(1366) },
        { description: "" },
        { preview: 1 },
        { preview: "x".repeat(4097) },
      ].map((patch) => ({
        options: [storage.options[0], { ...storage.options[1], ...patch }],
      })),
    ].map((patch) => ({ questions: [{ ...storage, ...patch }] })),
  ];
  for (const input of invalid)
    await expect(call(input)).rejects.toMatchObject({ code: "invalid_params" });
  expect(calls).toEqual([]);
});

test("enforces the Core form byte limit on serialized Unicode including escaped text", () => {
  const options = storage.options.map((o) => ({
    ...o,
    preview: "🌊".repeat(2048),
  }));
  const input = { questions: [{ ...storage, options, question: "界\n?" }] };
  const length = new TextEncoder().encode(
    JSON.stringify(form(input).questions),
  ).length;
  input.questions[0].question += "a".repeat(32768 - length);
  expect(form(input).questions).toHaveLength(1);
  input.questions[0].question += "a";
  expect(() => form(input)).toThrow("32 KiB");
});

test("empty, malformed, incomplete or duplicate answers cannot resume a decision", async () => {
  for (const answers of [
    null,
    {},
    { q0: [] },
    { q0: [" "] },
    { q0: "Device" },
    { q1: ["Device"] },
    { q0: ["Device", "Cloud"] },
    { q0: ["Cloud"], extra: [] },
    { q0: ["界".repeat(1366)] },
  ]) {
    bridge(answers);
    await expect(call({ questions: [storage] })).rejects.toMatchObject({
      code: "invalid_response",
    });
  }
  for (const q0 of [
    ["Search", "Search"],
    ["first", "second"],
  ]) {
    bridge({ q0 });
    await expect(call({ questions: [extras] })).rejects.toMatchObject({
      code: "invalid_response",
    });
  }
});

test("propagates expiry, cancellation and permission errors without replaying the question", async () => {
  for (const code of ["timeout", "turn_closed", "permission_denied"]) {
    const calls = bridge(null, code);
    await expect(call({ questions: [storage] })).rejects.toMatchObject({
      code,
    });
    expect(calls).toHaveLength(1);
  }
});

test("the ACP adapter continues the same session once with the answers, without replaying the request", async () => {
  const marker = "a".repeat(32);
  const sessionId = "fixture-session";
  const args = { questions: [storage, extras] };
  const chunk = (text: string) => ({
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
  const end = (id: number) => ({
    jsonrpc: "2.0",
    id,
    result: { stopReason: "end_turn" },
  });
  const frames = [
    {
      jsonrpc: "2.0",
      id: 1,
      result: { protocolVersion: 1, agentCapabilities: {} },
    },
    { jsonrpc: "2.0", id: 2, result: { sessionId } },
    chunk(
      `${manifest.tool.name.toUpperCase()} ${marker} ${JSON.stringify(args)}`,
    ),
    end(3),
    chunk("I will include tags."),
    end(4),
  ];
  const prompts: { sessionId: string; prompt: { text: string }[] }[] = [];
  const displayed: string[] = [];
  let asked = 0;
  // Only the transport and process frames are synthetic. The provider adapter,
  // fallback parser, tool handler and structured answer all use the real SDK.
  host.__infCall = (method, raw) => {
    const input = JSON.parse(raw);
    const ok = (value: unknown) => JSON.stringify({ ok: true, value });
    switch (method) {
      case "turn.skills":
        return ok([]);
      case "turn.tools":
        return ok([{ ...manifest.tool, marker }]);
      case "turn.report":
      case "process.cancelWith":
      case "process.stop":
        return ok(null);
      case "process.spawn":
        return ok({ id: "synthetic", cwd: "/fixture" });
      case "process.write":
        if (input.message.method === "session/prompt")
          prompts.push(input.message.params);
        return ok(null);
      case "process.read":
        return ok(frames.shift());
      case "turn.delta":
        displayed.push(input.text);
        return ok(null);
      case "turn.ask":
        asked++;
        return ok({ q0: ["Device"], q1: ["Tags", "Archive expired drafts"] });
      default:
        throw Error(`Unexpected call to ${method}`);
    }
  };
  const provider = definePlugin((ctx) => {
    ctx.turn.callTool = async (request) => {
      expect(request).toMatchObject({
        name: manifest.tool.name,
        arguments: args,
        fallback: true,
      });
      return (await call(request.arguments, request.fallback)) as Json;
    };
    ctx.providers.register(
      createAcp(ctx, {
        binary: "fixture",
        clientInfo: { name: "fixture.provider", version: "1.0.0" },
      }).provider,
    );
  });
  const text = "Configure draft storage.";
  expect(
    await provider("provider.run", {
      text,
      chatId: "chat",
      turnId: "turn",
      providerId: "fixture.provider",
    }),
  ).toEqual({ status: "completed" });
  expect(asked).toBe(1);
  expect(prompts.map((p) => p.sessionId)).toEqual([sessionId, sessionId]);
  const continuation = prompts[1].prompt[0].text;
  expect(continuation).toContain("Tags; Archive expired drafts");
  expect(continuation).toContain(storage.question);
  expect(continuation).not.toContain(text);
  expect(continuation).not.toContain(marker);
  expect(displayed.join("")).toBe("I will include tags.");
  expect(frames).toHaveLength(0);
});
