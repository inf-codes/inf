import { definePlugin, PluginError } from "@inf.codes/plugin-sdk/server";
import { statusForDisplay } from "./network.ts";

export default definePlugin((ctx) => {
  ctx.rpc.handle("status", async (input) => {
    if (Object.keys(input).length)
      throw new PluginError("invalid_params", "Status takes no arguments.");
    return statusForDisplay(await ctx.lan.status());
  });

  ctx.rpc.handle("configure", async (input) => {
    const fields = Object.keys(input);
    if (
      fields.length !== 1 ||
      fields[0] !== "enabled" ||
      typeof input.enabled !== "boolean"
    )
      throw new PluginError(
        "invalid_params",
        "Supply only a boolean enabled flag.",
      );
    return statusForDisplay(
      await ctx.lan.configure({ enabled: input.enabled }),
    );
  });
});
