import { definePlugin, text } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  ctx.rpc.handle("find", async (input) => {
    const phrase = text(input, "query").trim().toLowerCase();
    return (await ctx.chats.list())
      .filter(
        (chat) => !chat.archived && chat.title.toLowerCase().includes(phrase),
      )
      .slice(0, 10)
      .map((chat) => chat.title);
  });
});
