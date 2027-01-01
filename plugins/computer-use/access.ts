import {
  type PluginContext,
  PluginError,
  type ToolRequest,
} from "@inf.codes/plugin-sdk/server";
import { object } from "./driver.ts";

// Core supplies all three scope identifiers. Keep only the process identity,
// never titles, labels, text, tokens or an executable path.
export async function access(
  ctx: PluginContext,
  tool: ToolRequest,
  app: string,
) {
  const key = {
    scope: "chat",
    id: tool.chatId,
    key: `application.${app}`,
  } as const;
  const session = await ctx.runtime.sessionId();
  const provider = tool.providerId;
  const row = await ctx.values.get(key);
  const grant = row?.value;
  const pid =
    object(grant) && grant.provider === provider && grant.session === session
      ? grant.pid
      : null;
  const update = (pid: number | null) =>
    ctx.values.set({
      ...key,
      expectedRevision: row?.revision ?? 0,
      value: pid === null ? null : { session, provider, pid },
    });
  return {
    async disconnect() {
      if (row) await update(null);
      return { disconnected: true };
    },
    require(target: number) {
      if (pid !== target)
        throw new PluginError(
          "read_required",
          "Read the app in this chat before sending input.",
        );
    },
    async approve(target: number) {
      if (pid === target) return;
      const answer = await ctx.turn.ask({
        question: `Allow Computer Use in ${JSON.stringify(app)} (PID ${target}) on this Mac?\n${provider} will be able to read control labels, click and type in this app's windows across turns in this chat without further prompts. Window titles and labels can be saved in chat. Disable Computer Use or restart Core to revoke access.`,
        choices: ["Deny", "Allow app in this chat"],
      });
      if (answer !== "Allow app in this chat")
        throw new PluginError(
          "access_denied",
          "Computer Use denied. Stop here.",
        );
      await update(target);
    },
  };
}
