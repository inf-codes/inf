import {
  definePlugin,
  type Input,
  integer,
  PluginError,
  text,
} from "@inf.codes/plugin-sdk/server";
import { registerProposals } from "./proposal.ts";
import { registerAutomations } from "./tasks.ts";

const job = "report";
function options(input: Input) {
  return {
    job,
    params: input.label === undefined ? {} : { label: text(input, "label") },
  };
}

export default definePlugin((ctx) => {
  registerAutomations(ctx);
  registerProposals(ctx);
  ctx.jobs.register(job, async ({ runId, scheduledAt, params }) => {
    const chats = await ctx.chats.list();
    const label =
      params.label === undefined ? "Chat summary" : text(params, "label");
    await ctx.db.run({
      sql: "INSERT INTO reports(run_id, scheduled_at, label, chat_count) VALUES (?, ?, ?, ?)",
      params: [runId, scheduledAt, label, chats.length],
    });
    return { label, chatCount: chats.length };
  });
  ctx.rpc.handle("list", async () => {
    const { schedules, runs } = await ctx.jobs.list();
    return {
      schedules: schedules.filter((item) => item.job === job),
      runs: runs.filter((item) => item.job === job),
    };
  });
  ctx.rpc.handle("pause", (input) => {
    if (typeof input.paused !== "boolean")
      throw new PluginError("invalid_params", "Expected paused flag");
    return ctx.jobs.pause({ job, paused: input.paused });
  });
  ctx.rpc.handle("run", (input) =>
    ctx.jobs.run({
      ...options(input),
      operationId:
        input.operationId === undefined
          ? undefined
          : text(input, "operationId"),
    }),
  );
  ctx.rpc.handle("enqueue", (input) =>
    ctx.jobs.enqueue({
      ...options(input),
      operationId: text(input, "operationId"),
      dueAt: integer(input, "dueAt"),
    }),
  );
  ctx.rpc.handle("cancel", (input) =>
    ctx.jobs.cancel({ id: text(input, "id") }),
  );
  ctx.rpc.handle("reports", () =>
    ctx.db.all({
      sql: "SELECT run_id AS runId, scheduled_at AS scheduledAt, label, chat_count AS chatCount FROM reports ORDER BY rowid DESC LIMIT 100",
    }),
  );
});
