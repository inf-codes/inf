import type { Message, PluginContext } from "@inf.codes/plugin-sdk/server";

export async function recent(ctx: PluginContext, chatId: string) {
  let beforeTurnId: string | undefined;
  const messages: Message[] = [];
  for (let page = 0; page < 3; page++) {
    const result = await ctx.messages.page({ chatId, beforeTurnId, limit: 10 });
    messages.unshift(...result.messages);
    if (!result.hasMore || !result.turns.length) break;
    beforeTurnId = result.turns[0].id;
  }
  return messages;
}
