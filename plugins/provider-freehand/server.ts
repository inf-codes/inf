import { createAcp } from "@inf.codes/plugin-sdk/acp";
import { definePlugin, PluginError } from "@inf.codes/plugin-sdk/server";

// `freehand models` lists the active connection's slugs and optional display
// names, without capability metadata. Use Freehand's unknown-model levels.
const efforts = ["low", "medium", "high", "xhigh", "max"];
const slug = /^[A-Za-z0-9][A-Za-z0-9.:/_+@-]{0,191}$/;

function catalog(stdout: string) {
  const seen = new Set<string>();
  const models = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^(\S+)(?:\s{2,}\((.+)\))?$/.exec(line.trim());
    if (!match || !slug.test(match[1]) || seen.has(match[1])) continue;
    const id = match[1];
    const label = match[2]?.trim();
    const name =
      label && label.length <= 192 && !/[\p{Cc}\p{Cf}]/u.test(label)
        ? label
        : id;
    seen.add(id);
    models.push({ id, name, default: false, supportedEfforts: efforts });
    if (models.length === 512) break;
  }
  return models;
}

export default definePlugin((ctx) => {
  const { provider } = createAcp(ctx, {
    binary: "freehand",
    clientInfo: { name: "inf.provider-freehand", version: "0.2.0" },
    pluginTools: "selected",
    turnArgs: true,
  });
  ctx.rpc.handle("catalog", async () => {
    const { exitCode, stdout } = await ctx.process.run({
      binary: "freehand",
      operation: "catalog",
    });
    const models = exitCode === 0 && stdout ? catalog(stdout) : [];
    if (!models.length)
      throw new PluginError(
        "freehand_catalog",
        "Freehand returned no models. Check freehand login on the selected computer and refresh.",
      );
    return { models };
  });
  ctx.providers.register({
    respond: provider.respond,
    run(input) {
      // Freehand's shell cannot honour a sandbox or approval request.
      if (input.permission !== "full")
        throw new PluginError(
          "unsupported",
          "Choose Freehand in the model picker and confirm full access for this chat.",
        );
      if (
        (input.model && !slug.test(input.model)) ||
        (input.effort && !efforts.includes(input.effort)) ||
        input.serviceTier ||
        input.promptMode ||
        Object.keys(input.sessionOptions ?? {}).length
      )
        throw new PluginError(
          "unsupported",
          "Unsupported Freehand model or session options.",
        );
      return provider.run(input);
    },
  });
});
