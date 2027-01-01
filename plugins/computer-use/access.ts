import {
  type PluginContext,
  PluginError,
  type ToolRequest,
} from "@inf.codes/plugin-sdk/server";
import { type DriverStatus, object } from "./driver.ts";

// Windows reports process names with an .exe suffix. Use the same identity
// for matching a window, granting a chat access and revoking that grant.
export function appName(app: string, platform: DriverStatus["platform"]) {
  return platform === "windows" ? app.toLowerCase().replace(/\.exe$/, "") : app;
}

// Core supplies all three scope identifiers. Keep only the process identity,
// never titles, labels, text, tokens or an executable path.
export async function access(
  ctx: PluginContext,
  tool: ToolRequest,
  app: string,
) {
  const session = await ctx.runtime.sessionId();
  const provider = tool.providerId;
  const exact = `application.${app}`;
  const windows = `windows.${appName(app, "windows")}`;
  async function lookup(key: string) {
    const address = { scope: "chat", id: tool.chatId, key } as const;
    const row = await ctx.values.get(address);
    const grant = row?.value;
    return {
      present: grant != null,
      pid:
        object(grant) &&
        grant.provider === provider &&
        grant.session === session
          ? grant.pid
          : null,
      update: (pid: number | null) =>
        ctx.values.set({
          ...address,
          expectedRevision: row?.revision ?? 0,
          value: pid === null ? null : { session, provider, pid },
        }),
    };
  }
  return {
    async disconnect() {
      // Revocation and the preflight for input work without launching a driver.
      for (const key of [exact, windows]) {
        const grant = await lookup(key);
        if (grant.present) await grant.update(null);
      }
      return { disconnected: true };
    },
    async require(target: number) {
      for (const key of [exact, windows])
        if ((await lookup(key)).pid === target) return;
      throw new PluginError(
        "read_required",
        "Read the app in this chat before sending input.",
      );
    },
    async approve(target: number, platform: DriverStatus["platform"]) {
      const grant = await lookup(platform === "windows" ? windows : exact);
      if (grant.pid === target) return;
      const answer = await ctx.turn.ask({
        question: `Allow Computer Use in ${JSON.stringify(app)} (PID ${target}) on this computer?\n${provider} will be able to read control labels, click and type in this app's windows across turns in this chat without further prompts. Window titles and labels can be saved in chat. Disable Computer Use or restart Core to revoke access.`,
        choices: ["Deny", "Allow app in this chat"],
      });
      if (answer !== "Allow app in this chat")
        throw new PluginError(
          "access_denied",
          "Computer Use denied. Stop here.",
        );
      await grant.update(target);
    },
  };
}
