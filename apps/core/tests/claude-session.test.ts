import { expect, test } from "bun:test";
import { chmod, realpath } from "node:fs/promises";
import { join } from "node:path";
import { newProfile, start } from "./harness";

// biome-ignore lint/suspicious/noUndeclaredEnvVars: opt-in installed CLI
const cli = process.env.INF_TEST_CLAUDE;
const providerId = "inf.provider-claude";

// The CLI can make background requests. Run it with an empty home, a dummy
// API key and a sandbox allowing only our loopback Messages endpoint.
test.skipIf(!cli || process.platform !== "darwin")(
  "installed Claude Code caches only the stable Inf prefix and stops a partial replay",
  async () => {
    const home = newProfile();
    const prompts: { text: string; cache_control?: { type: string } }[][] = [];
    const endpoint = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        if (new URL(request.url).pathname !== "/v1/messages")
          return new Response(null, { status: 404 });
        const { messages, model, stream } = await request.json();
        prompts.push(messages[0].content);
        if (!stream) return new Response(null, { status: 400 });
        const message = {
          type: "message",
          id: "msg_local",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: 250,
            cache_creation_input_tokens: 10,
            cache_read_input_tokens: 586,
            output_tokens: 1,
          },
        };
        const events = [
          { type: "message_start", message },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "Local answer" },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 4 },
          },
          { type: "message_stop" },
        ];
        // The third response loses the stream after a visible text delta.
        if (prompts.length === 3) events.length = 3;
        return new Response(
          events
            .map(
              (event) =>
                `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
            )
            .join(""),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      },
    });
    const isolated = {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: home,
      TMPDIR: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      ANTHROPIC_API_KEY: "local-dummy-key",
      ANTHROPIC_BASE_URL: endpoint.url.origin,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      TERM: "dumb",
      LANG: "en_US.UTF-8",
    };
    const command = [
      "/usr/bin/sandbox-exec",
      "-p",
      `(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:${endpoint.port}"))`,
      await realpath(cli as string),
    ];
    const path = join(home, "claude");
    const core = start(newProfile(), undefined, {
      HOME: home,
      PATH: isolated.PATH,
    });
    try {
      await Bun.write(
        path,
        `#!${process.execPath} --no-env-file
const child = Bun.spawn([...${JSON.stringify(command)}, ...process.argv.slice(2)], {
  stdin:"inherit", stdout:"inherit", stderr:"ignore", env:${JSON.stringify(isolated)}
});
process.exit(await child.exited);`,
      );
      await chmod(path, 0o700);
      await core.call("binaries.bind", {
        plugin: providerId,
        binary: "claude",
        path,
      });
      const { chat } = await core.open();
      for (let n = 1; n <= 4; n++) {
        const text = `private-fixture-${n}`;
        const turn = await core.conversation("send", {
          chatId: chat.id,
          providerId,
          text,
          operationId: text,
        });
        const done = await core.waitFor(
          turn.id,
          n === 3 ? "failed" : "completed",
        );
        expect(prompts).toHaveLength(n);
        const blocks = prompts[n - 1];
        expect(blocks[0].cache_control?.type).toBe("ephemeral");
        expect(blocks[0].text).toContain("## Inf controls");
        expect(blocks[0].text).toBe(prompts[0][0].text);
        expect(blocks[0].text).not.toContain("private-fixture");
        expect(blocks[1].text).toBe(text);
        expect(blocks.at(-1)?.cache_control).toBeUndefined();
        const tags = blocks.at(-1)?.text;
        expect(tags).toContain("INF_CONTROL");
        expect(tags).toContain("INF_MEMORY");
        expect(tags?.match(/[0-9a-f]{32}/g)).toHaveLength(1);
        if (n > 1)
          expect(blocks.at(-1)?.text).not.toBe(prompts[n - 2].at(-1)?.text);
        if (n === 3) expect(done.error).toContain("response_interrupted");
        else {
          expect(done.usage).toMatchObject({
            input: 846,
            output: 4,
            used: 850,
          });
          expect(done.usage.limit).toBeGreaterThan(0);
        }
        const history = await core.conversation("history", { chatId: chat.id });
        expect(history.at(-1).text).toBe("Local answer");
      }
    } finally {
      await core.stop();
      endpoint.stop(true);
    }
  },
  30000,
);
