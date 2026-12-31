import {
  type Chat,
  definePlugin,
  type Input,
  integer,
  type PluginContext,
  PluginError,
  type StoredValue,
  type Turn,
} from "@inf.codes/plugin-sdk/server";
import { parseCall, type Settings, search, type Tool } from "./contract.ts";

const policy = { scope: "profile", key: "allowWrite" } as const;

function settings(row: StoredValue | null): Settings {
  return { allowWrite: row?.value === true, revision: row?.revision ?? 0 };
}

function checked(method: Tool, input: Input) {
  try {
    return parseCall(method, input);
  } catch (error) {
    throw new PluginError(
      "invalid_params",
      error instanceof Error ? error.message : "Invalid arguments.",
    );
  }
}

function provider(ctx: PluginContext, chatId: string) {
  return ctx.rpc.call<{ providerId: string; model?: string }>({
    plugin: "inf.conversation",
    method: "getProvider",
    params: { chatId },
  });
}

// Keep provider activity, commands, session options and attachments out of MCP.
function summary({ id, chatId, providerId, status, createdAt }: Turn) {
  return { id, chatId, providerId, status, createdAt };
}

function clipped(text: string, limit: number) {
  if (text.length <= limit) return text;
  const end = text.charCodeAt(limit - 1);
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? limit - 1 : limit);
}

function describe(chat: Chat) {
  const { id, workspaceId, title, pinned, archived, updatedAt } = chat;
  return {
    id,
    workspaceId,
    title: clipped(title, 240),
    pinned,
    archived,
    updatedAt,
  };
}

function pending(turn: Turn | null) {
  if (turn?.status !== "waiting_for_input" || !turn.interactionId) return null;
  // Flat choices include native execution approvals. They have no reliable
  // discriminator, so require review in Inf for every such interaction.
  if (turn.choices?.length) return { kind: "review_in_inf" };
  return {
    kind: turn.questions?.length ? "form" : "text",
    turnId: turn.id,
    interactionId: turn.interactionId,
    question: clipped(turn.question ?? "", 8192),
    questions: turn.questions?.map(
      ({ id, prompt, required, multiSelect, allowFreeText, options }) => ({
        id,
        prompt,
        required,
        multiSelect,
        allowFreeText,
        options: options.map(({ value, label, description }) => ({
          value,
          label,
          description,
        })),
      }),
    ),
  };
}

export default definePlugin((ctx) => {
  const status = async () => settings(await ctx.values.get(policy));
  ctx.rpc.handle("status", status);
  ctx.rpc.handle("configure", async (input) => {
    if (
      typeof input.allowWrite !== "boolean" ||
      Object.keys(input).length !== 2
    )
      throw new PluginError(
        "invalid_params",
        "Choose whether to allow writes.",
      );
    return settings(
      await ctx.values.set({
        ...policy,
        value: input.allowWrite,
        expectedRevision: integer(input, "expectedRevision"),
      }),
    );
  });

  for (const method of ["search", "read", "run"] as const) {
    ctx.rpc.handle(method, async (input) => {
      const call = checked(method, input);
      if (call.method === "search") {
        const writable =
          call.params.includeWrite === true && (await status()).allowWrite;
        return { commands: search(call.params, writable) };
      }
      if (call.method === "read") {
        const request = call.params;
        if (request.command === "chats.list") {
          const {
            workspaceId,
            query,
            archived = false,
            offset = 0,
            limit = 10,
          } = request;
          const term = query?.trim().toLowerCase() ?? "";
          const matches = (await ctx.chats.list({ workspaceId }))
            .filter(
              (chat) =>
                chat.archived === archived &&
                (chat.title.toLowerCase().includes(term) ||
                  chat.id.toLowerCase().includes(term)),
            )
            .sort(
              (a, b) =>
                (b.updatedAt ?? b.createdAt ?? 0) -
                (a.updatedAt ?? a.createdAt ?? 0),
            );
          const chats = [];
          for (const chat of matches.slice(offset, offset + limit)) {
            const last = await ctx.turns.last({ chatId: chat.id });
            chats.push({ ...describe(chat), status: last?.status ?? null });
          }
          return {
            chats,
            total: matches.length,
            nextOffset: offset + limit < matches.length ? offset + limit : null,
          };
        }
        const { chatId } = request;
        if (request.command === "chats.overview") {
          const chat = await ctx.chats.get({ chatId });
          const turn = await ctx.turns.last({ chatId });
          const { providerId, model } = await provider(ctx, chatId);
          return {
            chat: describe(chat),
            providerId,
            model,
            lastTurn: turn && summary(turn),
            pending: pending(turn),
          };
        }
        const page = await ctx.messages.page({
          chatId,
          beforeTurnId: request.beforeTurnId,
          limit: request.limit ?? 5,
        });
        const limit = Math.min(
          16384,
          Math.floor(48000 / Math.max(1, page.messages.length)),
        );
        return {
          turns: page.turns.map(summary),
          messages: page.messages.map(({ id, turnId, role, text }) => ({
            id,
            turnId,
            role,
            text: clipped(text, limit),
            truncated: text.length > limit,
          })),
          nextBeforeTurnId: page.hasMore ? page.turns[0]?.id : null,
        };
      }

      if (!(await status()).allowWrite)
        throw new PluginError(
          "permission_denied",
          "Enable writes in Settings → MCP first.",
        );
      const request = call.params;
      const { chatId } = request;
      if (request.command === "turns.start") {
        const chat = await ctx.chats.get({ chatId });
        const last = await ctx.turns.last({ chatId });
        const { providerId, model } = await provider(ctx, chatId);
        return summary(
          await ctx.turns.start({
            chatId,
            providerId,
            model,
            permission: "read-only",
            text: request.text,
            operationId: `mcp/${request.operationId}`,
            expectedChatRevision: chat.revision,
            expectedLastTurnId: last?.id ?? null,
          }),
        );
      }

      const { turnId, interactionId } = request;
      const turn = await ctx.turns.get({ turnId });
      if (
        turn.chatId !== chatId ||
        turn.status !== "waiting_for_input" ||
        turn.interactionId !== interactionId
      )
        throw new PluginError(
          "stale_interaction",
          "Read the current chat overview again.",
        );
      if (turn.choices?.length)
        throw new PluginError(
          "permission_denied",
          "Review this request directly in Inf.",
        );
      if (!!turn.questions?.length !== (request.answers !== undefined))
        throw new PluginError(
          "invalid_params",
          "Use answers for a form and answer for a text question.",
        );
      // Core checks form IDs, selected values and the interaction again in
      // the transaction that resumes the turn.
      return summary(
        await ctx.turns.respond({
          turnId,
          interactionId,
          answer: request.answer ?? JSON.stringify(request.answers),
        }),
      );
    });
  }
});
