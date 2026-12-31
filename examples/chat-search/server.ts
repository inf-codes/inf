import { definePlugin, text } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  ctx.rpc.handle("find", async (input) => {
    const query = text(input, "query").trim().toLowerCase();
    if (!query) return [];
    return (await ctx.chats.list())
      .filter(
        (chat) => !chat.archived && chat.title.toLowerCase().includes(query),
      )
      .slice(0, 10)
      .map((chat) => chat.title);
  });
});
