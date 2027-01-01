import type { PluginContext, TurnRequest } from "@inf.codes/plugin-sdk/server";

export async function submit(
  ctx: PluginContext,
  request: Pick<TurnRequest, "chatId" | "providerId" | "text" | "operationId">,
) {
  const turn = await ctx.turns.queue({ ...request, permission: "read-only" });
  return { id: turn.id, status: turn.status };
}
