import {
  definePlugin,
  integer,
  PluginError,
  text,
} from "@inf.codes/plugin-sdk/server";

const preference = (id: string) =>
  ({ scope: "chat", id, key: "providerId" }) as const;

export default definePlugin((ctx) => {
  ctx.rpc.handle("setProvider", (input) =>
    ctx.values.set({
      ...preference(text(input, "chatId")),
      value: text(input, "providerId"),
      expectedRevision:
        input.expectedRevision === undefined
          ? undefined
          : integer(input, "expectedRevision"),
    }),
  );
  ctx.rpc.handle("send", async (input) => {
    const chatId = text(input, "chatId");
    const providerId =
      input.providerId === undefined
        ? (await ctx.values.get(preference(chatId)))?.value
        : text(input, "providerId");
    if (typeof providerId !== "string" || !providerId.trim()) {
      throw new PluginError(
        "invalid_params",
        "Choose a provider for this chat",
      );
    }
    return ctx.turns.start({
      chatId,
      providerId,
      text: text(input, "text"),
      operationId: text(input, "operationId"),
    });
  });
  ctx.rpc.handle("get", (input) =>
    ctx.chats.get({ chatId: text(input, "chatId") }),
  );
  ctx.rpc.handle("list", (input) =>
    ctx.chats.list({
      workspaceId:
        input.workspaceId === undefined
          ? undefined
          : text(input, "workspaceId"),
    }),
  );
  ctx.rpc.handle("rename", (input) =>
    ctx.chats.rename({
      chatId: text(input, "chatId"),
      title: text(input, "title"),
      expectedRevision: integer(input, "expectedRevision"),
    }),
  );
  ctx.rpc.handle("history", (input) =>
    ctx.messages.list({ chatId: text(input, "chatId") }),
  );
  ctx.rpc.handle("turn", (input) =>
    ctx.turns.get({ turnId: text(input, "turnId") }),
  );
  ctx.rpc.handle("cancel", (input) =>
    ctx.turns.cancel({ turnId: text(input, "turnId") }),
  );
  ctx.rpc.handle("respond", (input) =>
    ctx.turns.respond({
      turnId: text(input, "turnId"),
      interactionId: text(input, "interactionId"),
      answer: text(input, "answer"),
    }),
  );
});
