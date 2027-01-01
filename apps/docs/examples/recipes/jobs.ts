import { definePlugin, text } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  ctx.jobs.register("report", ({ runId, scheduledAt }) => {
    return { runId, scheduledAt };
  });
  ctx.rpc.handle("schedule", async (input) => {
    const dueAt = await ctx.jobs.next({
      timezone: "Europe/Berlin",
      once: text(input, "when"),
      after: Date.now(),
    });
    return ctx.jobs.enqueue({
      job: "report",
      operationId: text(input, "operationId"),
      dueAt,
    });
  });
});
