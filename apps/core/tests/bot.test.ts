import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildPlugin } from "../../../packages/plugin-sdk/build";
import { newProfile, root, start } from "./harness";

const channelId = "1200000000000000001";
const userId = "1200000000000000002";

async function build(server?: string, platform = "telegram") {
  const example = join(root, "examples", `${platform}-bot`);
  const dir = newProfile();
  const manifest = await Bun.file(join(example, "plugin.json")).json();
  if (platform === "discord") {
    manifest.http.messages.url = manifest.http.messages.url.replace(
      "/0/",
      `/${channelId}/`,
    );
  }
  await Bun.write(join(dir, "plugin.json"), JSON.stringify(manifest));
  await Bun.write(
    join(dir, "route.ts"),
    `export const route = {
      telegramUserId: 123, chatId: "chat", providerId: "inf.provider-test",
      channelId:"${channelId}",userId:"${userId}",checkpointId:"v1"
    };`,
  );
  await Bun.write(
    join(dir, "server.ts"),
    server ?? Bun.file(join(example, "server.ts")),
  );
  await buildPlugin(dir);
  const compiled = join(dir, "dist/server.js");
  const file = join(dir, "plugins.json");
  await Bun.write(
    file,
    JSON.stringify([
      {
        manifest: await Bun.file(join(dir, "dist/plugin.json")).json(),
        source: await Bun.file(compiled).text(),
      },
    ]),
  );
  return { compiled, file, manifest };
}

test("HTTP is available only in a declared job and requires the bound secret before DNS", async () => {
  const { file, manifest } = await build(`
    import {definePlugin} from "@inf.codes/plugin-sdk/server";
    export default definePlugin(ctx=>{
      ctx.rpc.handle("status",()=>ctx.http.request({endpoint:"updates"}));
      ctx.jobs.register("poll",({params})=>ctx.http.request(params));
    });`);
  const core = start(newProfile(), file);
  const plugin = manifest.id;
  try {
    const [info] = await core.call("plugins.list");
    expect(info.http).toEqual(manifest.http);
    await expect(core.plugin(plugin, "status")).rejects.toMatchObject({
      code: "permission_denied",
    });
    await expect(core.plugin(plugin, "worker.poll")).rejects.toMatchObject({
      code: "permission_denied",
    });

    async function failure(params: object) {
      const job = await core.call("jobs.run", { plugin, job: "poll", params });
      for (let n = 0; n < 100; n++) {
        const { runs } = await core.call("jobs.list", { plugin });
        const run = runs.find((r: { id: string }) => r.id === job.id);
        if (run?.status === "failed") return run.error;
        await Bun.sleep(20);
      }
      throw Error("Job did not fail");
    }
    expect(await failure({ endpoint: "unknown" })).toBe("permission_denied");
    expect(
      await failure({ endpoint: "updates", url: "https://another.invalid/" }),
    ).toBe("invalid_params");
    expect(await failure({ endpoint: "updates" })).toBe("secret_missing");
  } finally {
    await core.stop();
  }
});

test("bot filters senders, checkpoints ignored updates, and retries an interrupted delivery with the same operation ID", async () => {
  const { compiled } = await build();
  const { default: bot } = await import(compiled);
  const bridge = globalThis as {
    __infCall?: (method: string, params: string) => string;
  };
  const original = bridge.__infCall;
  const job = {
    job: "poll",
    runId: "run",
    operationId: "operation",
    scheduledAt: 0,
    params: {},
  };
  const offsets: number[] = [];
  const sends: object[] = [];
  let checkpoint: { value: number; revision: number } | null = null;
  let configured = false;
  let interrupt = true;
  const updates = [
    {
      update_id: 1,
      message: {
        from: { id: 42, is_bot: false },
        chat: { id: 123, type: "private" },
        text: "stranger",
      },
    },
    {
      update_id: 2,
      message: {
        from: { id: 123, is_bot: false },
        chat: { id: 123, type: "group" },
        text: "group",
      },
    },
    {
      update_id: 3,
      message: {
        from: { id: 123, is_bot: true },
        chat: { id: 123, type: "private" },
        text: "bot",
      },
    },
    {
      update_id: 4,
      message: {
        from: { id: 123, is_bot: false },
        chat: { id: 123, type: "private" },
        text: "hello",
      },
    },
  ];
  try {
    bridge.__infCall = (method, raw) => {
      const input = JSON.parse(raw);
      const reply = (value: unknown) => JSON.stringify({ ok: true, value });
      const fail = (code: string) =>
        JSON.stringify({ ok: false, error: { code, message: code } });
      switch (method) {
        case "secrets.status":
          expect(input).toEqual({ set: "bot", key: "token" });
          return reply({ configured });
        case "values.get":
          return reply(checkpoint);
        case "http.request":
          expect(input.endpoint).toBe("updates");
          offsets.push(input.body.offset);
          return reply({ status: 200, body: { ok: true, result: updates } });
        case "values.set":
          expect(input.expectedRevision).toBe(checkpoint?.revision ?? 0);
          if (input.value === 5 && interrupt) {
            interrupt = false;
            return fail("write_interrupted");
          }
          checkpoint = {
            value: input.value,
            revision: input.expectedRevision + 1,
          };
          return reply(checkpoint);
        case "rpc.call":
          sends.push(input);
          if (sends.length === 1) return fail("chat_busy");
          return reply({ id: "turn" });
        default:
          throw Error(`Unexpected callback ${method}`);
      }
    };
    expect(await bot("worker.poll", job)).toEqual({ ready: false });
    expect(offsets).toEqual([]);
    configured = true;
    expect(await bot("worker.poll", job)).toEqual({
      ready: true,
      accepted: 0,
      busy: true,
    });
    await expect(bot("worker.poll", job)).rejects.toMatchObject({
      code: "write_interrupted",
    });
    expect(await bot("worker.poll", job)).toEqual({
      ready: true,
      accepted: 1,
      busy: false,
    });
    expect(await bot("worker.poll", job)).toEqual({
      ready: true,
      accepted: 0,
      busy: false,
    });
    expect(offsets).toEqual([0, 4, 4, 5]);
    expect(sends).toEqual(
      Array(3).fill({
        plugin: "inf.conversation",
        method: "send",
        params: {
          chatId: "chat",
          providerId: "inf.provider-test",
          operationId: "telegram:123:4",
          text: "hello",
        },
      }),
    );
  } finally {
    bridge.__infCall = original;
  }
});

test("Discord seeds without replay, filters channel and sender, fails closed on a cursor gap", async () => {
  const { compiled, file, manifest } = await build(undefined, "discord");
  const core = start(newProfile(), file);
  try {
    const [info] = await core.call("plugins.list");
    expect(info.http).toEqual(manifest.http);
    expect(await core.plugin(manifest.id, "status")).toEqual({ ready: false });
  } finally {
    await core.stop();
  }
  const { default: bot } = await import(compiled);
  const bridge = globalThis as {
    __infCall?: (method: string, params: string) => string;
  };
  const original = bridge.__infCall;
  const poll = () =>
    bot("worker.poll", {
      job: "poll",
      runId: "run",
      operationId: "operation",
      scheduledAt: 0,
      params: {},
    });
  const sends: object[] = [];
  let checkpoint: { value: string; revision: number } | null = null;
  const message = (id: number, edits: object = {}) => ({
    channel_id: channelId,
    id: `126000000000000000${id}`,
    author: { id: userId },
    type: 0,
    content: "!inf run a task",
    ...edits,
  });
  let messages: object[] = [message(1)];
  let busy = true;
  try {
    bridge.__infCall = (method, raw) => {
      const input = JSON.parse(raw);
      const reply = (value: unknown) => JSON.stringify({ ok: true, value });
      switch (method) {
        case "secrets.status":
          expect(input).toEqual({ set: "discord", key: "token" });
          return reply({ configured: true });
        case "values.get":
          return reply(checkpoint);
        case "http.request":
          expect(input).toEqual({ endpoint: "messages" });
          return reply({ status: 200, body: messages });
        case "values.set":
          expect(input.expectedRevision).toBe(checkpoint?.revision ?? 0);
          checkpoint = {
            value: input.value,
            revision: input.expectedRevision + 1,
          };
          return reply(checkpoint);
        case "rpc.call":
          if (busy) {
            busy = false;
            return JSON.stringify({
              ok: false,
              error: { code: "chat_busy", message: "Busy" },
            });
          }
          sends.push(input);
          return reply({ id: "turn" });
        default:
          throw Error(`Unexpected callback ${method}`);
      }
    };
    expect(await poll()).toEqual({ ready: true, seeded: true });
    expect(sends).toHaveLength(0);
    messages = [
      message(8),
      message(7, { content: "!inf first" }),
      message(6, { author: { id: "other" } }),
      message(5, { author: { id: userId, bot: true } }),
      message(4, { webhook_id: "webhook" }),
      message(3, { type: 19 }),
      message(2, { content: "ignore this" }),
      message(1),
    ];
    expect(await poll()).toEqual({ ready: true, accepted: 0, busy: true });
    expect(await poll()).toEqual({ ready: true, accepted: 2, busy: false });
    expect(sends).toEqual(
      [7, 8].map((n) => ({
        plugin: "inf.conversation",
        method: "send",
        params: {
          chatId: "chat",
          providerId: "inf.provider-test",
          text: n === 7 ? "first" : "run a task",
          operationId: `discord:${channelId}:${message(n).id}`,
        },
      })),
    );
    expect(await poll()).toEqual({ ready: true, accepted: 0, busy: false });
    messages = [message(9)];
    await expect(poll()).rejects.toMatchObject({ code: "cursor_gap" });
    messages = [message(9, { channel_id: "other" }), message(8)];
    await expect(poll()).rejects.toMatchObject({ code: "discord_error" });
    expect(sends).toHaveLength(2);
  } finally {
    bridge.__infCall = original;
  }
});
