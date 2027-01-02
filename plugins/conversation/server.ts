import {
  type Attachment,
  definePlugin,
  type Input,
  integer,
  PluginError,
  type QueuePolicyInput,
  type TurnOptions,
  type TurnRequest,
  text,
} from "@inf.codes/plugin-sdk/server";
import { schedule } from "./queue.ts";

const preference = (id: string) =>
  ({ scope: "chat", id, key: "providerId" }) as const;
const defaultProvider = { scope: "profile", key: "providerId" } as const;
const notebook = "inf.provider-notes";
// A preferred provider is never a full-access grant.
const freehand = "inf.provider-freehand";
const localAgents = new Set([
  "inf.provider-codex",
  "inf.provider-claude",
  "inf.provider-antigravity",
]);

function persistentProvider(input: Input) {
  const id = text(input, "providerId");
  if (id === freehand)
    throw new PluginError(
      "invalid_params",
      "Choose Freehand in the model picker and confirm access in this chat.",
    );
  return id;
}

// Plain provider IDs predate per-chat model selection. Keep the two values
// under one revision to avoid applying a model to a different provider.
function selection(value: unknown) {
  if (typeof value === "string") return { providerId: value };
  if (
    value &&
    typeof value === "object" &&
    "providerId" in value &&
    typeof value.providerId === "string" &&
    "model" in value &&
    typeof value.model === "string"
  ) {
    return { providerId: value.providerId, model: value.model };
  }
  return undefined;
}

export default definePlugin((ctx) => {
  ctx.rpc.handle("schedule", (input) => schedule(input as QueuePolicyInput));
  ctx.rpc.handle("getProvider", async (input) => {
    const stored =
      input.chatId === undefined
        ? null
        : await ctx.values.get(preference(text(input, "chatId")));
    const fallback = await ctx.values.get(defaultProvider);
    // Retired providers can remain in older chat preferences. Use the local
    // notebook for a missing adapter, never silently send to another model.
    const preferenceValue = selection(stored?.value ?? fallback?.value);
    const preferred = preferenceValue?.providerId;
    const providers = await ctx.providers.list();
    const available = preferred && providers.some((p) => p.id === preferred);
    // A suggestion is for the interactive composer only. Never change the
    // destination of an automation, a retired provider or a notebook.
    const ready = providers.filter(
      (p) => p.enabled && p.configured && p.id !== freehand,
    );
    const suggestedProviderId =
      !stored &&
      !fallback &&
      !providers.some((p) => p.id === notebook) &&
      ready.length === 1 &&
      localAgents.has(ready[0].id)
        ? ready[0].id
        : undefined;
    return {
      providerId: available ? preferred : notebook,
      suggestedProviderId,
      model: available ? preferenceValue?.model : undefined,
      revision: stored?.revision ?? 0,
      defaultRevision: fallback?.revision ?? 0,
    };
  });
  ctx.rpc.handle("setDefaultProvider", (input) =>
    ctx.values.set({
      ...defaultProvider,
      value: text(input, "providerId"),
      expectedRevision: integer(input, "expectedRevision"),
    }),
  );
  ctx.rpc.handle("setProvider", (input) =>
    ctx.values.set({
      ...preference(text(input, "chatId")),
      value:
        input.model === undefined
          ? persistentProvider(input)
          : {
              providerId: persistentProvider(input),
              model: text(input, "model"),
            },
      expectedRevision:
        input.expectedRevision === undefined
          ? undefined
          : integer(input, "expectedRevision"),
    }),
  );
  const submit = async (input: Input, queued: boolean) => {
    const chatId = text(input, "chatId");
    const selected =
      input.providerId === undefined
        ? selection((await ctx.values.get(preference(chatId)))?.value)
        : undefined;
    const providerId =
      input.providerId === undefined
        ? (selected?.providerId ??
          (await ctx.values.get(defaultProvider))?.value)
        : text(input, "providerId");
    if (typeof providerId !== "string" || !providerId.trim()) {
      throw new PluginError(
        "invalid_params",
        "Choose a provider for this chat",
      );
    }
    if (providerId === freehand && input.providerId === undefined)
      throw new PluginError(
        "invalid_params",
        "Select Freehand explicitly and confirm full access for this chat.",
      );
    const chat = await ctx.chats.get({ chatId });
    const message = text(input, "text");
    const options = input as TurnOptions;
    const result = await (queued ? ctx.turns.queue : ctx.turns.start)({
      contextRef: input.contextRef as TurnRequest["contextRef"],
      model:
        options.model ??
        (selected?.providerId === providerId ? selected.model : undefined),
      effort: options.effort,
      permission: options.permission,
      serviceTier: options.serviceTier,
      sessionOptions: options.sessionOptions,
      promptMode: options.promptMode,
      attachments: options.attachments,
      chatId,
      providerId,
      text: message,
      operationId: text(input, "operationId"),
    });
    if (!chat.title || (chat.title === "New chat" && chat.revision === 1)) {
      // Only seed an unconfigured chat. A later manual choice always wins.
      if (providerId !== freehand)
        await ctx.values
          .set({
            ...preference(chatId),
            value: providerId,
            expectedRevision: 0,
          })
          .catch(() => undefined);
      const title = Array.from(message.trim().replace(/\s+/gu, " "))
        .slice(0, 80)
        .join("");
      // Sending already succeeded. A concurrent rename must win without causing a retry.
      await ctx.chats
        .rename({ chatId, title, expectedRevision: chat.revision })
        .catch(() => undefined);
    }
    return result;
  };
  ctx.rpc.handle("steer", (input) =>
    ctx.turns.steer({
      turnId: text(input, "turnId"),
      text: text(input, "text"),
      operationId: text(input, "operationId"),
    }),
  );
  ctx.rpc.handle("retry", (input) =>
    ctx.turns.retry({
      turnId: text(input, "turnId"),
      operationId: text(input, "operationId"),
    }),
  );
  ctx.rpc.handle("send", (input) => submit(input, false));
  ctx.rpc.handle("queue", (input) => submit(input, true));
  ctx.rpc.handle("queued", (input) =>
    ctx.turns.queued({ chatId: text(input, "chatId") }),
  );
  ctx.rpc.handle("dequeue", (input) =>
    ctx.turns.dequeue({ chatId: text(input, "chatId"), id: text(input, "id") }),
  );
  ctx.rpc.handle("stageAttachment", (input) =>
    ctx.turns.stageAttachment({
      chatId: text(input, "chatId"),
      operationId: text(input, "operationId"),
      index: integer(input, "index"),
      name: text(input, "name"),
      mime: text(input, "mime") as Attachment["mime"],
      size: integer(input, "size"),
      offset: integer(input, "offset"),
      data: text(input, "data"),
    }),
  );
  ctx.rpc.handle("attachments", (input) => {
    const turnId = text(input, "turnId");
    const output = input.output === true;
    if (input.index === undefined && input.offset === undefined)
      return ctx.turns.attachments({ turnId, output });
    return ctx.turns.attachments({
      turnId,
      output,
      index: integer(input, "index"),
      offset: integer(input, "offset"),
    });
  });
  ctx.rpc.handle("update", (input) =>
    ctx.chats.update({
      chatId: text(input, "chatId"),
      expectedRevision: integer(input, "expectedRevision"),
      pinned: input.pinned as boolean | undefined,
      archived: input.archived as boolean | undefined,
      deleted: input.deleted as boolean | undefined,
    }),
  );
  async function seedProvider(
    chatId: string,
    value: string | { providerId: string; model: string },
  ) {
    try {
      await ctx.values.set({
        ...preference(chatId),
        value,
        expectedRevision: 0,
      });
    } catch (e) {
      // A repeated creation must keep any subsequent manual selection.
      if (!(e instanceof PluginError) || e.code !== "revision_conflict")
        throw e;
    }
  }
  ctx.rpc.handle("subchat", async (input) => {
    const chatId = text(input, "chatId");
    const operationId = text(input, "operationId");
    const workspaceId = text(input, "workspaceId");
    const saved = selection((await ctx.values.get(preference(chatId)))?.value);
    const child = await ctx.chats.create({
      workspaceId,
      parentChatId: chatId,
      title: "New chat",
      operationId,
    });
    if (saved) {
      await seedProvider(
        child.id,
        saved.model === undefined
          ? saved.providerId
          : { providerId: saved.providerId, model: saved.model },
      );
    }
    return child;
  });
  ctx.rpc.handle("fork", async (input) => {
    const chatId = text(input, "chatId");
    const source = await ctx.chats.get({ chatId });
    const turnId = text(input, "turnId");
    const branch = await ctx.chats.fork({
      chatId,
      turnId,
      operationId: text(input, "operationId"),
      title: "Fork · " + source.title,
    });
    const { providerId } = await ctx.turns.get({ turnId });
    if (providerId !== freehand) await seedProvider(branch.id, providerId);
    return branch;
  });
  ctx.rpc.handle("forward", (input) =>
    ctx.messages.forward({
      messageId: text(input, "messageId"),
      chatId: text(input, "chatId"),
      operationId: text(input, "operationId"),
    }),
  );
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
  ctx.rpc.handle("page", (input) =>
    ctx.messages.page({
      chatId: text(input, "chatId"),
      beforeTurnId:
        input.beforeTurnId === undefined
          ? undefined
          : text(input, "beforeTurnId"),
      limit: input.limit === undefined ? undefined : integer(input, "limit"),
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
