import { createAcp } from "@inf.codes/plugin-sdk/acp";
import { definePlugin, PluginError } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  const { provider } = createAcp(ctx, {
    binary: "freehand",
    clientInfo: { name: "inf.provider-freehand", version: "0.1.0" },
    pluginTools: "selected",
  });
  ctx.providers.register({
    respond: provider.respond,
    run(input) {
      // Freehand's shell cannot honour a sandbox or approval request.
      if (input.permission !== "full")
        throw new PluginError(
          "unsupported",
          "Enable Freehand in the composer to allow full access for this chat.",
        );
      if (
        input.model ||
        input.effort ||
        input.serviceTier ||
        input.promptMode ||
        Object.keys(input.sessionOptions ?? {}).length
      )
        throw new PluginError(
          "unsupported",
          "Configure the model and session options in Freehand.",
        );
      return provider.run(input);
    },
  });
});
