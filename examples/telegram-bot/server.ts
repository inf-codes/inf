import {
  definePlugin,
  type Input,
  integer,
  PluginError,
  type Turn,
} from "@inf.codes/plugin-sdk/server";
import { route } from "./route.ts";

const secret = { set: "bot", key: "token" };
const checkpoint = { scope: "profile", key: "telegram.offset" } as const;

function object(value: unknown): Input | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Input;
}

function allowedText(message: Input | undefined) {
  const author = object(message?.from);
  const chat = object(message?.chat);
  if (
    chat?.type === "private" &&
    chat.id === route.telegramUserId &&
    author?.id === route.telegramUserId &&
    author.is_bot === false &&
    typeof message?.text === "string" &&
    message.text.trim()
  ) {
    return message.text;
  }
}

export default definePlugin((ctx) => {
  async function status() {
    const { configured } = await ctx.secrets.status(secret);
    const ready =
      configured &&
      Number.isSafeInteger(route.telegramUserId) &&
      route.telegramUserId > 0 &&
      Boolean(route.chatId.trim()) &&
      Boolean(route.providerId.trim());
    return { ready };
  }
  ctx.rpc.handle("status", status);
  ctx.rpc.handle("poll", () => ctx.jobs.run({ job: "poll" }));

  ctx.jobs.register("poll", async () => {
    if (!(await status()).ready) return { ready: false };
    const previous = await ctx.values.get(checkpoint);
    let offset = integer({ offset: previous?.value ?? 0 }, "offset");
    const { body } = await ctx.http.request({
      endpoint: "updates",
      body: { offset, limit: 10, timeout: 0, allowed_updates: ["message"] },
    });
    const data = object(body);
    if (data?.ok !== true || !Array.isArray(data.result))
      throw new PluginError("telegram_error", "Unexpected update response");

    let revision = previous?.revision ?? 0;
    let accepted = 0;
    for (const raw of data.result) {
      const update = object(raw);
      const id = integer(update ?? {}, "update_id");
      if (id < offset) continue;
      const text = allowedText(object(update?.message));
      if (text) {
        try {
          await ctx.rpc.call<Turn>({
            plugin: "inf.conversation",
            method: "send",
            params: {
              chatId: route.chatId,
              providerId: route.providerId,
              text,
              operationId: `telegram:${route.telegramUserId}:${id}`,
            },
          });
          accepted++;
        } catch (error) {
          // Leave this update pending while the destination is busy.
          if (error instanceof PluginError && error.code === "chat_busy")
            return { ready: true, accepted, busy: true };
          throw error;
        }
      }
      // A repeated delivery after a crash reuses the same Core operation ID.
      // No source message or credential is copied to the job result.
      offset = id + 1;
      revision = (
        await ctx.values.set({
          ...checkpoint,
          value: offset,
          expectedRevision: revision,
        })
      ).revision;
    }
    return { ready: true, accepted, busy: false };
  });
});
