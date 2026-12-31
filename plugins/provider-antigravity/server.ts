import { createAcp } from "@inf.codes/plugin-sdk/acp";
import { definePlugin, PluginError } from "@inf.codes/plugin-sdk/server";

const binary = "agy";

// Only forward the windows displayed by the limits panel. In particular,
// the CLI response also includes a conversation ID and a free-form report.
function limits(stdout: string | null) {
  let groups: unknown;
  try {
    groups = JSON.parse(stdout ?? "").command?.data?.groups;
  } catch {
    // The local CLI can print a login message instead of JSON.
  }
  if (!Array.isArray(groups))
    throw new PluginError(
      "antigravity_usage",
      "Unable to read usage. Check agy login on the selected computer.",
    );
  const windows = [];
  for (const group of groups.slice(0, 16)) {
    if (typeof group?.name !== "string" || !Array.isArray(group.buckets))
      continue;
    for (const bucket of group.buckets.slice(0, 8)) {
      const remaining = bucket?.remaining_fraction;
      const period = bucket?.window;
      if (
        !Number.isFinite(remaining) ||
        remaining < 0 ||
        remaining > 1 ||
        typeof period !== "string" ||
        !period
      )
        continue;
      const label = period === "weekly" ? "7d" : period.slice(0, 24);
      const reset =
        typeof bucket.reset_time === "string"
          ? Date.parse(bucket.reset_time)
          : NaN;
      windows.push({
        name: `${group.name.slice(0, 80)} · ${label}`,
        usedPercent: Math.round((1 - remaining) * 10000) / 100,
        ...(reset > 0 && { resetsAt: Math.floor(reset / 1000) }),
      });
    }
  }
  return { windows };
}

export default definePlugin((ctx) => {
  const acp = createAcp(ctx, {
    binary,
    clientInfo: { name: "inf.provider-antigravity", version: "0.1.0" },
  });
  ctx.providers.register(acp.provider);
  ctx.rpc.handle("catalog", async () => {
    const result = await acp.catalog();
    if (!result.models.length)
      throw new PluginError(
        "antigravity_catalog",
        "Antigravity returned no models. Check agy login on the selected computer and refresh.",
      );
    return result;
  });
  ctx.rpc.handle("limits", async () => {
    const { exitCode, stdout } = await ctx.process.run({
      binary,
      operation: "limits",
    });
    return limits(exitCode === 0 ? stdout : null);
  });
});
