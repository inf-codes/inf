// Preload only in an isolated Bun child. The real worker entry point must
// read one JSON request from stdin without starting any agent or tool.
import assert from "node:assert/strict";
import { boundedJson, handleText } from "./text";

const [, , mode, provider] = process.argv;
assert.equal(mode, "--plain-text");
assert.equal(process.argv.length, 4);
assert.equal(process.env.PATH, "");
const forbidden = () => process.exit(83);
const expected = Number(process.env.EXPECTED_CALLS);
Object.assign(Bun, { spawn: forbidden, spawnSync: forbidden });

let calls = 0;
function complete(model: string, text: string) {
  assert.equal(++calls, 1);
  assert.equal(model, provider === "codex" ? "demo" : "claude-test");
  const data = JSON.parse(text.split("\n").at(-1) ?? "null");
  assert.ok(data === "propose_automation" || data === "🟣".repeat(120_000));
  return "Synthetic response";
}

Bun.plugin({
  name: "test-text-host",
  setup(builder) {
    const filter = /(?:-inline-host\.js|^\.\/text)$/;
    const namespace = "text-host";
    builder.onResolve({ filter }, ({ path }) => ({ path, namespace }));
    builder.onLoad({ filter, namespace }, ({ path }) => {
      if (path === "./text") {
        return {
          loader: "object",
          exports: {
            boundedJson,
            handleText,
            codexCatalog: async () => ({
              models: [
                {
                  slug: "demo",
                  visibility: "list",
                  supported_reasoning_levels: [{ effort: "low" }],
                },
              ],
            }),
          },
        };
      }
      if (provider !== "codex" || !path.endsWith("codex-inline-host.js"))
        return forbidden();
      return {
        loader: "object",
        exports: {
          experimental_providerBridge: new Proxy({}, { get: forbidden }),
          default: {
            handlers: {
              "codex.ai.status": async () =>
                expected ? { ready: true } : forbidden(),
              "codex.ai.complete": async (request: {
                model: string;
                prompt: string;
              }) => {
                assert.deepEqual(Object.keys(request).sort(), [
                  "effort",
                  "maxChars",
                  "model",
                  "prompt",
                  "timeoutMs",
                ]);
                return {
                  ok: true,
                  text: complete(request.model, request.prompt),
                };
              },
            },
          },
        },
      };
    });
  },
});
Object.assign(globalThis, {
  async fetch(url: string, init: RequestInit) {
    if (!expected) return forbidden();
    assert.equal(provider, "claude-code");
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    const body = JSON.parse(String(init.body));
    assert.deepEqual(Object.keys(body).sort(), [
      "max_tokens",
      "messages",
      "model",
    ]);
    assert.equal(body.messages.length, 1);
    const text = complete(body.model, body.messages[0].content);
    return Response.json({
      model: body.model,
      stop_reason: "end_turn",
      content: [{ type: "text", text }],
    });
  },
});
process.on("exit", () => assert.equal(calls, expected));
