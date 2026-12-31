import { definePlugin, PluginError, text } from "@inf.codes/plugin-sdk/server";
import { fileFormat, previewText } from "./contract.ts";

export default definePlugin((ctx) => {
  ctx.rpc.handle("preview", async (input) => {
    const chatId = text(input, "chatId");
    const file = text(input, "file");
    const format = fileFormat(file);
    if (
      Object.keys(input).length !== 2 ||
      chatId.length > 256 ||
      chatId !== chatId.trim() ||
      !format
    )
      throw new PluginError(
        "invalid_params",
        "Expected a chat and a relative HTML or Markdown file.",
      );

    const chat = await ctx.chats.get({ chatId });
    if (chat.id !== chatId || !chat.workspaceId)
      throw new PluginError("no_workspace", "This chat has no workspace.");

    const { path, content } = await ctx.files.read({
      workspaceId: chat.workspaceId,
      path: file,
    });
    if (path !== file || !previewText(content))
      throw new PluginError(
        "invalid_file",
        "Expected UTF-8 text up to 128 KiB.",
      );
    return { format, content };
  });
});
