import {
  definePlugin,
  integer,
  type PluginContext,
  PluginError,
  text,
} from "@inf.codes/plugin-sdk/server";
import { decide, maxLimit, type Settings, validLimit } from "./limits.ts";

async function read(ctx: PluginContext) {
  const row = await ctx.db.get<Settings>({
    sql: 'SELECT hostLimit AS "limit", overallLimit, revision FROM limits WHERE id=1',
  });
  if (!row || !validLimit(row.limit) || !validLimit(row.overallLimit))
    throw new PluginError(
      "invalid_settings",
      "Could not read the saved limits.",
    );
  return row;
}

function conflict() {
  return new PluginError(
    "revision_conflict",
    "Limits changed on another device. Reload settings and try again.",
  );
}

export default definePlugin((ctx) => {
  ctx.rpc.handle("admit", async (input) => {
    // Core invokes the plugin installed on the execution node. No cross-node
    // lookup or mutation is needed while it holds a place in the queue.
    text(input, "nodeId");
    const running = integer(input, "running");
    const overallRunning = integer(input, "overallRunning");
    const availableParallelism = integer(input, "availableParallelism");
    return decide(
      await read(ctx),
      running,
      overallRunning,
      availableParallelism,
    );
  });

  ctx.rpc.handle("overview", () => read(ctx));

  // The manifest schema subset cannot express nullable integers.
  ctx.rpc.handle("configure", async (input) => {
    const expected = integer(input, "expectedRevision");
    const host = Object.hasOwn(input, "limit");
    const overall = Object.hasOwn(input, "overallLimit");
    if (
      (!host && !overall) ||
      Object.keys(input).some(
        (key) => !["expectedRevision", "limit", "overallLimit"].includes(key),
      )
    )
      throw new PluginError(
        "invalid_params",
        "Specify a host or overall limit.",
      );
    const current = await read(ctx);
    const limit = host ? input.limit : current.limit;
    const overallLimit = overall ? input.overallLimit : current.overallLimit;
    if (!validLimit(limit) || !validLimit(overallLimit))
      throw new PluginError(
        "invalid_params",
        `Use a whole number from 1 to ${maxLimit} or null.`,
      );
    if (expected !== current.revision) throw conflict();
    if (current.limit === limit && current.overallLimit === overallLimit)
      return current;

    const { changes } = await ctx.db.run({
      sql: "UPDATE limits SET hostLimit=?, overallLimit=?, revision=revision+1 WHERE id=1 AND revision=?",
      params: [limit, overallLimit, expected],
    });
    if (!changes) throw conflict();
    return { limit, overallLimit, revision: expected + 1 };
  });
});
