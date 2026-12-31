import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildPlugin } from "../../../packages/plugin-sdk/build";
import { newProfile, root, start } from "./harness";

type Core = ReturnType<typeof start>;
type Run = {
  id: string;
  status: string;
  kind: string;
  startedAt: number;
  finishedAt: number;
  result: unknown;
};
const plugin = "inf.automation";
const job = "report";

async function packageFile(interval = false) {
  const dir = newProfile();
  const original = join(root, "plugins/automation");
  const manifest = await Bun.file(join(original, "plugin.json")).json();
  if (interval) {
    manifest.jobs.report = { intervalSeconds: 1 };
    await Bun.write(
      join(dir, "server.ts"),
      `
      import {definePlugin} from "@inf.codes/plugin-sdk/server";
      export default definePlugin(ctx=>{
        ctx.jobs.register("report",({params})=>{
          const until=Date.now()+(params.delay??0);
          while(Date.now()<until){}
          return {ran:true};
        });
        ctx.rpc.handle("list",params=>ctx.jobs.list());
        ctx.rpc.handle("run",params=>ctx.jobs.run(params));
      });
    `,
    );
  } else {
    await Bun.write(
      join(dir, "server.ts"),
      Bun.file(join(original, "server.ts")),
    );
    await Bun.write(
      join(dir, "migrations.ts"),
      Bun.file(join(original, "migrations.ts")),
    );
  }
  await Bun.write(join(dir, "plugin.json"), JSON.stringify(manifest));
  await buildPlugin(dir);
  const pkg = {
    manifest: await Bun.file(join(dir, "dist/plugin.json")).json(),
    source: await Bun.file(join(dir, "dist/server.js")).text(),
  };
  const file = join(dir, "packages.json");
  await Bun.write(file, JSON.stringify([pkg]));
  return file;
}

async function until(core: Core, match: (run: Run) => boolean): Promise<Run> {
  for (let i = 0; i < 120; i++) {
    const current = (await core.call("jobs.list", { plugin })).runs.find(match);
    if (current) return current;
    await Bun.sleep(25);
  }
  throw Error("Timed out waiting for job");
}

test("private worker methods, durable UTC schedules, idempotent enqueue and cancellation", async () => {
  const file = await packageFile();
  const profile = newProfile();
  const core = start(profile, file);
  let queued: string;
  try {
    const [info] = await core.call("plugins.list");
    expect(info.methods).not.toContain("worker.report");
    await expect(core.plugin(plugin, "worker.report")).rejects.toMatchObject({
      code: "permission_denied",
    });
    const [schedule] = (await core.plugin(plugin, "list")).schedules;
    expect(new Date(schedule.nextAt).toISOString()).toContain("T09:00:00.000Z");
    expect(await core.plugin(plugin, "pause", { paused: true })).toMatchObject({
      paused: true,
      nextAt: null,
    });
    const future = await core.plugin(plugin, "enqueue", {
      operationId: "skip",
      dueAt: Date.now() + 60_000,
    });
    expect(
      await core.plugin(plugin, "cancel", { id: future.id }),
    ).toMatchObject({ status: "cancelled" });
    const manual = await core.plugin(plugin, "run", {
      label: "On demand",
      operationId: "manual",
    });
    const done = await until(
      core,
      (r) => r.id === manual.id && r.status === "completed",
    );
    expect(done.result).toEqual({ label: "On demand", chatCount: 0 });
    const input = {
      operationId: "next",
      dueAt: Date.now() + 650,
      label: "Reminder",
    };
    const run = await core.plugin(plugin, "enqueue", input);
    queued = run.id;
    expect(run.status).toBe("queued");
    expect(await core.plugin(plugin, "enqueue", input)).toEqual(run);
    await expect(
      core.plugin(plugin, "enqueue", { ...input, label: "different" }),
    ).rejects.toMatchObject({ code: "operation_conflict" });
  } finally {
    await core.stop();
  }
  const recovered = start(profile, file);
  try {
    expect((await recovered.plugin(plugin, "list")).schedules[0].paused).toBe(
      true,
    );
    await until(recovered, (r) => r.id === queued && r.status === "completed");
    expect(
      (await recovered.plugin(plugin, "reports")).map(
        (r: { label: string }) => r.label,
      ),
    ).toEqual(["Reminder", "On demand"]);
    const failed = await recovered.call("jobs.run", {
      plugin,
      job,
      params: { label: 12 },
    });
    expect(
      await until(
        recovered,
        (r) => r.id === failed.id && r.status === "failed",
      ),
    ).toMatchObject({ error: "invalid_params" });
    expect(
      (await recovered.plugin(plugin, "pause", { paused: false })).nextAt,
    ).toBeGreaterThan(Date.now());
  } finally {
    await recovered.stop();
  }
});

test("interval claims serialize a worker and never replay a running job after a crash", async () => {
  const file = await packageFile(true);
  const profile = newProfile();
  const core = start(profile, file);
  const input = { plugin, job, operationId: "crash", params: { delay: 650 } };
  let crashed: string;
  try {
    await until(
      core,
      (r) => r.kind === "scheduled" && r.status === "completed",
    );
    await core.call("jobs.pause", { plugin, job, paused: true });
    await expect(
      core.plugin(plugin, "run", { plugin: "not.owner", job }),
    ).rejects.toMatchObject({ code: "permission_denied" });
    const first = await core.call("jobs.run", {
      plugin,
      job,
      params: { delay: 400 },
    });
    const second = await core.call("jobs.run", { plugin, job });
    const a = await until(
      core,
      (r) => r.id === first.id && r.status === "completed",
    );
    const b = await until(
      core,
      (r) => r.id === second.id && r.status === "completed",
    );
    expect(b.startedAt).toBeGreaterThanOrEqual(a.finishedAt);
    crashed = (await core.call("jobs.run", input)).id;
    await until(core, (r) => r.id === crashed && r.status === "running");
    core.proc.kill("SIGKILL");
    await core.proc.exited;
  } finally {
    await core.stop();
  }
  const recovered = start(profile, file);
  try {
    expect(await recovered.call("jobs.run", input)).toMatchObject({
      id: crashed,
      status: "interrupted",
    });
    const list = await recovered.call("jobs.list", { plugin });
    expect(list.runs.filter((r: Run) => r.id === crashed)).toHaveLength(1);
    expect(list.schedules[0].paused).toBe(true);
  } finally {
    await recovered.stop();
  }
}, 10000);
