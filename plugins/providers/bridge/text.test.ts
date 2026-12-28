import { expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { prepareHost } from "./build";
import { boundedJson, handleText, matchesCodexModel } from "./text";
import { probeEnvironment } from "./worker";

const dist = join(import.meta.dir, "dist");
const home = join(dist, ".provider-self-check");
const isolated = {
  ...probeEnvironment(),
  HOME: home,
  USERPROFILE: home,
  CODEX_HOME: home,
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
};
const source = join(dist, "codex-host.js");
const bundle = join(dist, "codex-inline-host.js");
test.skipIf(!existsSync(source) || !existsSync(bundle))(
  "the verified Codex host sends one text request and never accepts an interrupted stream or another model",
  async () => {
    const expected = prepareHost("codex", await Bun.file(source).arrayBuffer());
    expect((await Bun.file(bundle).text()) === expected).toBe(true);
    const result = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        join(import.meta.dir, "text-host.fixture.ts"),
      ],
      {
        env: isolated,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: 5000,
      },
    );
    expect(result.success).toBe(true);
  },
);

const input = {
  profile: "brief",
  provider: "codex",
  model: "demo",
  text: "Summarize these notes",
  instructions: "Return a short label.",
  maxChars: 64,
};
const sample = {
  slug: "demo",
  display_name: "Example",
  visibility: "list",
  input_modalities: ["text"],
  supported_reasoning_levels: [{ effort: "high" }, { effort: "low" }],
};

test("Codex response IDs allow only the requested model or its verified snapshot", () => {
  const alias = "gpt-5.4-mini";
  const version = "gpt-5.4-mini-2026-03-17";
  expect(matchesCodexModel(alias, alias)).toBe(true);
  expect(matchesCodexModel(alias, version)).toBe(true);
  expect(matchesCodexModel(version, alias)).toBe(false);
  expect(matchesCodexModel(alias, "gpt-5.4-mini-2026-03-18")).toBe(false);
  expect(matchesCodexModel(alias, "gpt-5.4-2026-03-05")).toBe(false);
  expect(matchesCodexModel("local", "local-2026-03-17")).toBe(false);
  expect(matchesCodexModel("local", undefined)).toBe(false);
});

test("the private pipe accepts a full Unicode budget and rejects oversized JSON", async () => {
  const request = {
    ...input,
    profile: "context",
    instructions: "a".repeat(8192),
    text: "🟣".repeat(120_000),
    maxChars: 240,
  };
  const limit = 1024 * 1024;
  expect(await boundedJson(Response.json(request), limit)).toEqual(request);
  expect(
    await boundedJson(new Response("x".repeat(limit + 1)), limit),
  ).toBeUndefined();
  const result = await handleText(
    {
      id: "codex",
      catalog: async () => ({ models: [sample] }),
      handlers: {
        "codex.ai.status": async () => ({ ready: true }),
        "codex.ai.complete": async (message) => {
          expect(message.timeoutMs).toBe(23_000);
          expect(message.prompt.endsWith(JSON.stringify(request.text))).toBe(
            true,
          );
          return { ok: true, text: "x".repeat(240) };
        },
      },
    },
    request,
  );
  expect(result).toEqual({ text: "x".repeat(240) });
  const apiResult = await handleText(
    {
      id: "claude-code",
      key: "synthetic",
      request: async (_, init) => {
        const body = JSON.parse(String(init.body));
        expect(body.max_tokens).toBe(240);
        expect(
          body.messages[0].content.endsWith(JSON.stringify(request.text)),
        ).toBe(true);
        return Response.json(success);
      },
    },
    { ...request, provider: "claude-code", model: "claude-test" },
  );
  expect(apiResult).toEqual({ text: "Summary of notes" });
});

test("Codex lists and rechecks the cheapest supported effort for both text features", async () => {
  for (const usesApiKey of [true, false]) {
    const calls: unknown[] = [];
    const row = (slug: string, ...efforts: string[]) => ({
      ...sample,
      slug,
      display_name: slug,
      supported_in_api: true,
      default_reasoning_level: "high",
      supported_reasoning_levels: efforts.map((effort) => ({ effort })),
    });
    const models = [
      row("no-reasoning", "high", "minimal", "none"),
      row("minimal-only", "minimal"),
      row("low-cost", "high", "medium", "low"),
      row("high-cost", "medium", "high"),
      row("unknown"),
      { ...row("chat-only", "low"), supported_in_api: false },
    ];
    const connection: Parameters<typeof handleText>[0] = {
      id: "codex",
      catalog: async () => ({ models }),
      handlers: {
        "codex.ai.status": async () => ({ ready: true, usesApiKey }),
        "codex.ai.complete": async ({ model, effort }) => {
          calls.push({ model, effort });
          return { ok: true, text: "Result" };
        },
      },
    };
    const allowed = [
      { model: "no-reasoning", effort: "none" },
      { model: "minimal-only", effort: "minimal" },
      { model: "low-cost", effort: "low" },
      ...(!usesApiKey ? [{ model: "chat-only", effort: "low" }] : []),
    ];
    expect(await handleText(connection, { provider: "codex" })).toEqual(
      allowed.map(({ model }) => ({ id: model, name: model })),
    );
    expect(calls).toBeEmpty();
    for (const profile of ["brief", "context"]) {
      for (const { slug: model } of models) {
        expect(
          await handleText(connection, { ...input, model, profile }),
        ).toEqual(
          allowed.some((item) => item.model === model)
            ? { text: "Result" }
            : { error: "failed" },
        );
      }
    }
    models[2] = row("low-cost", "high");
    for (const profile of ["brief", "context"]) {
      expect(
        await handleText(connection, { ...input, model: "low-cost", profile }),
      ).toEqual({ error: "failed" });
    }
    expect(calls).toEqual([...allowed, ...allowed]);
  }
});

test("Codex offers only usable local models and invokes just the text handler with the selected model", async () => {
  const calls: unknown[] = [];
  const connection: Parameters<typeof handleText>[0] = {
    id: "codex",
    catalog: async () => ({
      models: [
        sample,
        { ...sample, slug: "chat-only", supported_in_api: false },
        { ...sample, slug: "hidden", visibility: "hide" },
        { ...sample, slug: "audio", input_modalities: ["audio"] },
        {
          ...sample,
          slug: "expensive",
          supported_reasoning_levels: [{ effort: "high" }],
        },
        { ...sample, slug: "invalid/slug" },
      ],
    }),
    handlers: {
      "codex.ai.status": async () => ({ ready: true, usesApiKey: true }),
      "codex.ai.complete": async (request, { signal }) => {
        calls.push(request);
        expect(signal.aborted).toBe(false);
        return { ok: true, text: "  Summary of notes  " };
      },
    },
  };
  expect(await handleText(connection, { provider: "codex" })).toEqual([
    { id: "demo", name: "Example" },
  ]);
  expect(calls).toBeEmpty();
  expect(await handleText(connection, input)).toEqual({
    text: "Summary of notes",
  });
  expect(calls).toEqual([
    {
      model: "demo",
      prompt: expect.stringMatching(
        /^Return a short label\.\n[\s\S]*\n"Summarize these notes"$/,
      ),
      effort: "low",
      timeoutMs: 10000,
      maxChars: 64,
    },
  ]);
  await handleText(connection, { ...input, profile: "context" });
  expect(calls.at(-1)).toMatchObject({ timeoutMs: 23_000, maxChars: 64 });
  connection.catalog = async () => ({ models: [] });
  expect(await handleText(connection, input)).toEqual({ error: "failed" });
  expect(calls).toHaveLength(2);
});

test("no extra metadata, alternate provider, empty or unbounded prompt reaches a worker", async () => {
  const status = mock(async () => ({ ready: false }));
  const complete = mock(async () => ({ ok: true as const, text: "unused" }));
  const connection = {
    id: "codex" as const,
    catalog: async () => ({ models: [sample] }),
    handlers: { "codex.ai.status": status, "codex.ai.complete": complete },
  };
  for (const invalid of [
    null,
    {},
    { provider: "claude-code" },
    { ...input, provider: "other" },
    { ...input, model: "--flag" },
    { ...input, instructions: "" },
    { ...input, text: " " },
    { ...input, profile: "unknown" },
    { ...input, text: "x".repeat(401) },
    { ...input, instructions: "x".repeat(513) },
    { ...input, maxChars: 65 },
    { ...input, profile: "context", text: "x".repeat(120_001) },
    { ...input, profile: "context", instructions: "x".repeat(8193) },
    { ...input, maxChars: 0 },
    { ...input, maxChars: 257 },
    { ...input, attachments: [] },
    { ...input, session: "test" },
    { ...input, tools: ["run"] },
    { ...input, cwd: "private" },
    { ...input, history: [] },
  ]) {
    expect(await handleText(connection, invalid)).toEqual({ error: "failed" });
  }
  expect(status).not.toHaveBeenCalled();
  expect(await handleText(connection, input)).toEqual({
    error: "auth_required",
  });
  expect(complete).not.toHaveBeenCalled();
});

const claude = { ...input, provider: "claude-code", model: "claude-test" };
test("--plain-text reads only stdin and never starts the bridge or executes dynamic actions", () => {
  for (const selection of [input, claude]) {
    const request = { ...selection, text: "propose_automation" };
    for (const [payload, allowed] of [
      [request, true],
      [
        {
          ...request,
          profile: "context",
          text: "🟣".repeat(120_000),
          maxChars: 240,
        },
        true,
      ],
      [{ ...request, dynamicTools: [{ name: "propose_automation" }] }, false],
      [{ ...request, text: "x".repeat(401) }, false],
    ] as const) {
      const result = Bun.spawnSync(
        [
          process.execPath,
          "--no-env-file",
          "--preload",
          join(import.meta.dir, "text-worker.fixture.ts"),
          join(import.meta.dir, "worker.ts"),
          "--plain-text",
          request.provider,
        ],
        {
          env: {
            ...isolated,
            ANTHROPIC_API_KEY: "synthetic",
            EXPECTED_CALLS: allowed ? "1" : "0",
          },
          stdin: Buffer.from(JSON.stringify(payload)),
          stdout: "pipe",
          stderr: "pipe",
          timeout: 5000,
        },
      );
      expect(result.stderr.toString()).toBe("");
      expect(result.success).toBe(true);
      expect(JSON.parse(result.stdout.toString())).toEqual(
        allowed ? { text: "Synthetic response" } : { error: "failed" },
      );
    }
  }
}, 20_000);

const success = {
  model: claude.model,
  stop_reason: "end_turn",
  content: [{ type: "text", text: "Summary of notes" }],
};

test("Anthropic uses its own explicit API connection, live catalog and a one-message request", async () => {
  const request = mock(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("x-api-key")).toBe("synthetic");
    if (init.method === "GET") {
      expect(url).toBe("https://api.anthropic.com/v1/models?limit=100");
      expect(init.body).toBeUndefined();
      return Response.json({
        data: [
          {
            id: "claude-test",
            type: "model",
            display_name: "Example",
            private: "omit",
          },
          { id: "wrong", type: "model" },
          { id: "claude-bad", type: "other" },
        ],
      });
    }
    expect(init.method).toBe("POST");
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(JSON.parse(String(init.body))).toEqual({
      model: "claude-test",
      max_tokens: 64,
      messages: [
        {
          role: "user",
          content: expect.stringContaining(JSON.stringify(input.text)),
        },
      ],
    });
    return Response.json(success);
  });
  const api = { id: "claude-code" as const, key: "synthetic", request };
  const query = { provider: "claude-code" };
  expect(await handleText({ ...api, key: undefined }, query)).toEqual({
    error: "auth_required",
  });
  expect(request).not.toHaveBeenCalled();
  expect(await handleText(api, query)).toEqual([
    { id: "claude-test", name: "Example" },
  ]);
  expect(await handleText(api, claude)).toEqual({ text: "Summary of notes" });
  expect(request).toHaveBeenCalledTimes(2);
});

test("Claude accepts the exact dated or dateless ID returned by its catalog", async () => {
  const models = [
    "claude-haiku-4-5-20251001",
    "claude-sonnet-4-6",
    "claude-haiku-5-5",
    "claude-sonnet-5-6",
    "claude-opus-5-6",
  ];
  let returned = "";
  const sent: string[] = [];
  const request = mock(async (_url: string, init: RequestInit) => {
    if (init.method === "GET")
      return Response.json({
        data: models.map((id) => ({ id, type: "model" })),
      });
    sent.push(JSON.parse(String(init.body)).model);
    return Response.json({ ...success, model: returned });
  });
  const api = { id: "claude-code" as const, key: "synthetic", request };
  expect(await handleText(api, { provider: api.id })).toEqual(
    models.map((id) => ({ id, name: id })),
  );
  for (const model of models) {
    returned = model;
    expect(await handleText(api, { ...claude, model })).toEqual({
      text: "Summary of notes",
    });
    returned = `${model}-20260101`;
    expect(await handleText(api, { ...claude, model })).toEqual({
      error: "failed",
    });
  }
  expect(sent).toEqual(models.flatMap((id) => [id, id]));
  expect(request).toHaveBeenCalledTimes(1 + sent.length);
});

test("truncated responses, substituted models, tools, oversized payloads and private diagnostics fail closed", async () => {
  for (const request of [
    async () => Response.json({ ...success, model: "other" }),
    async () => Response.json({ ...success, stop_reason: "max_tokens" }),
    async () =>
      Response.json({
        ...success,
        content: [{ type: "tool_use", text: "private" }],
      }),
    async () =>
      Response.json({
        ...success,
        content: [...success.content, ...success.content],
      }),
    async () =>
      Response.json({
        ...success,
        content: [{ type: "text", text: "x".repeat(65) }],
      }),
    async () =>
      Response.json({
        ...success,
        content: [{ type: "text", text: "Line\nLine" }],
      }),
    async () => Response.json({ ...success, extra: "x".repeat(16384) }),
    async () => new Response("private", { status: 429 }),
    async () => {
      throw Error("private diagnostic");
    },
  ]) {
    const transport = mock(request);
    expect(
      await handleText(
        { id: "claude-code", key: "synthetic", request: transport },
        claude,
      ),
    ).toEqual({ error: "failed" });
    expect(transport).toHaveBeenCalledTimes(1);
  }
});
