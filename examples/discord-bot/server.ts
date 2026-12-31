import {
  definePlugin,
  type Input,
  PluginError,
  type Turn,
} from "@inf.codes/plugin-sdk/server";
import { route } from "./route.ts";

const secret = { set: "discord", key: "token" };
const checkpoint = {
  scope: "profile",
  key: `discord.cursor:${route.channelId}:${route.checkpointId}`,
} as const;
const snowflake = /^[1-9][0-9]{0,19}$/;
const prefix = "!inf ";

function object(value: unknown): Input | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Input;
}

function readMessage(value: unknown) {
  const message = object(value);
  if (
    message?.channel_id !== route.channelId ||
    typeof message.id !== "string" ||
    !snowflake.test(message.id)
  )
    throw new PluginError("discord_error", "Unexpected channel message");
  const author = object(message.author);
  const allowed =
    message.type === 0 &&
    !message.webhook_id &&
    author?.id === route.userId &&
    !author.bot &&
    !author.system &&
    typeof message.content === "string" &&
    message.content.startsWith(prefix);
  return {
    id: message.id,
    text: allowed ? String(message.content).slice(prefix.length).trim() : "",
  };
}

export default definePlugin((ctx) => {
  async function status() {
    const { configured } = await ctx.secrets.status(secret);
    const ready =
      configured &&
      snowflake.test(route.channelId) &&
      snowflake.test(route.userId) &&
      Boolean(route.chatId.trim()) &&
      Boolean(route.providerId.trim());
    return { ready };
  }
  ctx.rpc.handle("status", status);
  ctx.rpc.handle("poll", () => ctx.jobs.run({ job: "poll" }));

  ctx.jobs.register("poll", async () => {
    if (!(await status()).ready) return { ready: false };
    const previous = await ctx.values.get(checkpoint);
    const { body } = await ctx.http.request({ endpoint: "messages" });
    if (!Array.isArray(body) || body.length > 50)
      throw new PluginError("discord_error", "Unexpected channel history");
    // Discord returns the newest messages first. Seed once without replaying
    // old messages, even when they contain commands from the allowed user.
    const messages = body.map(readMessage);
    if (!previous) {
      await ctx.values.set({
        ...checkpoint,
        value: messages[0]?.id ?? "0",
        expectedRevision: 0,
      });
      return { ready: true, seeded: true };
    }
    const emptyStart = previous.value === "0";
    const index = emptyStart
      ? messages.length
      : messages.findIndex((m) => m.id === previous.value);
    if (index < 0 || (emptyStart && messages.length === 50))
      throw new PluginError(
        "cursor_gap",
        "Review missing messages before reseeding",
      );

    let revision = previous.revision;
    let accepted = 0;
    for (const { id, text } of messages.slice(0, index).reverse()) {
      if (text) {
        try {
          await ctx.rpc.call<Turn>({
            plugin: "inf.conversation",
            method: "send",
            params: {
              chatId: route.chatId,
              providerId: route.providerId,
              text,
              operationId: `discord:${route.channelId}:${id}`,
            },
          });
          accepted++;
        } catch (error) {
          if (error instanceof PluginError && error.code === "chat_busy")
            return { ready: true, accepted, busy: true };
          throw error;
        }
      }
      revision = (
        await ctx.values.set({
          ...checkpoint,
          value: id,
          expectedRevision: revision,
        })
      ).revision;
    }
    return { ready: true, accepted, busy: false };
  });
});
