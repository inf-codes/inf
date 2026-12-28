// Run in a disposable process with an empty environment. The imported pinned
// host gets a synthetic account and an in-memory stream for every request.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { handleText } from "./text";

let api = false;
let calls = 0;
let model: string;
let returned: string | undefined;
let mode: string;

Object.assign(fs, {
  async readFile(path: string) {
    assert.equal(path, join(process.env.CODEX_HOME ?? "", "auth.json"));
    return JSON.stringify(
      api
        ? { auth_mode: "apikey", OPENAI_API_KEY: "synthetic" }
        : {
            auth_mode: "chatgpt",
            tokens: { account_id: "synthetic", access_token: "synthetic" },
          },
    );
  },
});
Object.assign(globalThis, {
  async fetch(url: string, init: RequestInit) {
    calls++;
    assert.equal(
      url,
      api
        ? "https://api.openai.com/v1/responses"
        : "https://chatgpt.com/backend-api/codex/responses",
    );
    assert.equal(init.redirect, "error");
    const payload = JSON.parse(String(init.body));
    assert.equal(payload.model, model);
    assert.deepEqual(payload.reasoning, { effort: "low" });
    assert.equal(payload.store, false);
    assert.equal(payload.stream, true);
    assert.equal(payload.tools, undefined);
    assert.equal(payload.input.length, 1);
    assert.equal(payload.input[0].role, "user");
    assert.equal(payload.input[0].content.length, 1);
    assert.equal(payload.input[0].content[0].type, "input_text");
    assert.ok(payload.input[0].content[0].text.endsWith('"sample"'));
    const delta =
      'data: {"type":"response.output_text.delta","delta":"Partial"}\n\n';
    const result = {
      type: "response.completed",
      response: {
        status: mode === "incomplete" ? "incomplete" : "completed",
        model: returned,
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: "Summary" }],
          },
        ],
      },
    };
    return new Response(
      mode === "disconnected"
        ? delta
        : `${delta}data: ${JSON.stringify(result)}\n\n`,
    );
  },
});

const { default: host } = await import("./dist/codex-inline-host.js");
const connection = {
  id: "codex" as const,
  handlers: host.handlers,
  catalog: async () => ({
    models: [
      {
        slug: model,
        visibility: "list",
        supported_reasoning_levels: [{ effort: "low" }],
      },
    ],
  }),
};
const alias = "gpt-5.4-mini";
const snapshot = "gpt-5.4-mini-2026-03-17";
for (api of [false, true]) {
  for (const [requested, response, stream, accept] of [
    [alias, alias, "success", true],
    [alias, snapshot, "success", true],
    [snapshot, snapshot, "success", true],
    [snapshot, alias, "success", false],
    [alias, "gpt-5.4-2026-03-05", "success", false],
    [alias, "gpt-5.4-mini-2026-03-18", "success", false],
    [alias, `${snapshot}-other`, "success", false],
    [alias, undefined, "success", false],
    [alias, snapshot, "incomplete", false],
    [alias, snapshot, "disconnected", false],
    ["gpt-5.3-codex", "gpt-5.3-codex", "success", true],
    ["gpt-5.3-codex", "gpt-5.3-codex-2026-03-17", "success", false],
  ] as const) {
    model = requested;
    returned = response;
    mode = stream;
    const count = calls;
    const result = await handleText(connection, {
      profile: "brief",
      provider: "codex",
      model,
      instructions: "Return a short label.",
      text: "sample",
      maxChars: 64,
    });
    assert.equal(calls, count + 1);
    assert.deepEqual(
      result,
      accept ? { text: "Summary" } : { error: "failed" },
    );
  }
}
