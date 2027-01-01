import { definePlugin, text } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  ctx.rpc.handle("titles", async (input) => {
    const workspaceId = text(input, "workspaceId");
    const chats = await ctx.chats.list({ workspaceId });
    return chats.filter((chat) => !chat.archived).map((chat) => chat.title);
  });
});
