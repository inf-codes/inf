import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { newProfile, start } from "./harness";

type Core = ReturnType<typeof start>;
const plugin = "inf.automation";
const api =
  (core: Core) =>
  (method: string, params: object = {}) =>
    core.plugin(plugin, method, params);
const ref = ({ id, version }: { id: string; version: number }) => ({
  id,
  version,
});
const basePlan = {
  title: "Daily review",
  timezone: "Europe/Berlin",
  target: "source",
  schedule: { kind: "delay", minutes: 60 },
  steps: ["Review"],
};
async function setup(core: Core) {
  await core.useEchoFixture();
  const { chat, project } = await core.open("Review source");
  const turn = await core.conversation("send", {
    chatId: chat.id,
    operationId: "source",
    text: "Original prompt",
    permission: "full",
    model: "fixture-model",
    effort: "high",
    serviceTier: "fast",
    sessionOptions: { mode: "write" },
    attachments: [{ name: "notes.txt", mime: "text/plain", data: "YWJj" }],
  });
  await core.waitFor(turn.id, "completed");
  return {
    project,
    chat,
    input: {
      source: chat.id,
      turnId: turn.id,
      requestId: "create-1",
      plan: basePlan,
    },
  };
}

async function ended(core: Core, id: string) {
  for (let i = 0; i < 100; i++) {
    const current = (await api(core)("tasks")).find(
      (row: { id: string }) => row.id === id,
    );
    if (current && !current.active && current.recent.length) return current;
    await Bun.sleep(50);
  }
  throw Error("No automation result");
}

test("time zone previews, validation, idempotent creation and versioned changes", async () => {
  const core = start();
  try {
    const call = api(core);
    const { chat, project, input } = await setup(core);
    const { nextAt } = await call("preview", {
      timezone: "Asia/Tokyo",
      schedule: { kind: "cron", expression: "0 9 * * MON-FRI" },
    });
    expect(new Date(nextAt).getUTCHours()).toBe(0);
    expect(nextAt).toBeGreaterThan(Date.now());
    const date = new Date(Date.now() + 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 16);
    expect(
      await call("preview", {
        timezone: "UTC",
        schedule: { kind: "once", at: date },
      }),
    ).toEqual({ nextAt: Date.parse(`${date}:00Z`) });
    for (const schedule of [
      { kind: "delay", minutes: 0 },
      { kind: "delay", minutes: 525601 },
      { kind: "once", at: "2001-01-01T04:30" },
      { kind: "cron", expression: "* * *" },
    ])
      await expect(
        call("preview", { timezone: "UTC", schedule }),
      ).rejects.toMatchObject({ code: "invalid_params" });
    for (const patch of [
      { timezone: "Invalid/Zone" },
      { title: "a".repeat(81) },
      { steps: [" "] },
      { steps: Array(9).fill("go") },
      { target: "another" },
    ])
      await expect(
        call("create", { ...input, plan: { ...basePlan, ...patch } }),
      ).rejects.toMatchObject({ code: "invalid_params" });
    const other = await core.open("Unrelated");
    await expect(
      call("create", { ...input, source: other.chat.id }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    const task = await call("create", input);
    expect(task).toMatchObject({
      source: chat.id,
      projectId: project.id,
      version: 1,
      active: null,
      paused: false,
      recent: [],
      plan: basePlan,
    });
    expect(await call("create", input)).toEqual(task);
    await expect(
      call("create", { ...input, plan: { ...basePlan, title: "Other" } }),
    ).rejects.toMatchObject({ code: "operation_conflict" });
    const paused = await call("setPaused", { ...ref(task), paused: true });
    expect(paused.paused).toBe(true);
    await expect(call("archive", ref(task))).rejects.toMatchObject({
      code: "revision_conflict",
    });
    const edited = await call("edit", {
      ...ref(paused),
      plan: {
        ...basePlan,
        title: "Morning review",
        schedule: { kind: "cron", expression: "0 8 * * *" },
      },
    });
    expect(edited.paused).toBe(true);
    const resumed = await call("setPaused", { ...ref(edited), paused: false });
    expect(resumed).toMatchObject({
      paused: false,
      plan: { title: "Morning review" },
    });
    expect(await call("archive", ref(resumed))).toEqual({
      id: task.id,
      archived: true,
    });
    expect(await call("tasks")).toEqual([]);
  } finally {
    await core.stop();
  }
});

test("Run now sends consecutive safe turns to one new chat on the source workspace", async () => {
  const core = start();
  try {
    const call = api(core);
    const { chat, input } = await setup(core);
    const task = await call("create", {
      ...input,
      turnId: undefined,
      plan: { ...basePlan, target: "new", steps: ["First", "Second"] },
    });
    const run = await call("runNow", ref(task));
    expect(run.active).toMatchObject({ status: "running", total: 2 });
    await expect(call("runNow", ref(task))).rejects.toMatchObject({
      code: "revision_conflict",
    });
    await expect(call("archive", ref(run))).rejects.toMatchObject({
      code: "busy",
    });
    const result = await ended(core, task.id);
    expect(result).toMatchObject({
      paused: false,
      nextAt: task.nextAt,
      active: null,
      recent: [{ status: "completed", step: 1, total: 2 }],
    });
    const chatId = result.recent[0].chatId;
    expect(chatId).not.toBe(chat.id);
    expect(await core.conversation("get", { chatId })).toMatchObject({
      workspaceId: chat.workspaceId,
      title: basePlan.title,
    });
    const { turns, messages } = await core.conversation("page", { chatId });
    expect(turns).toHaveLength(2);
    for (const turn of turns) {
      expect(turn).toMatchObject({
        providerId: "inf.provider-test",
        model: "fixture-model",
        effort: "high",
        serviceTier: "fast",
        permission: "read-only",
        attachments: [],
        status: "completed",
      });
      expect(turn.sessionOptions).toBeNull();
    }
    expect(messages.map((m: { text: string }) => m.text)).toEqual([
      "First",
      "Echo: First",
      "Second",
      "Echo: Second",
    ]);
    expect(
      (await core.conversation("page", { chatId: chat.id })).turns,
    ).toHaveLength(1);
    expect((await call("list")).runs).toEqual([]);
  } finally {
    await core.stop();
  }
}, 12000);

test("a missed one-off runs once after restart with no client action, then supports restart", async () => {
  const profile = newProfile();
  const core = start(profile);
  let task: { id: string; source: string };
  try {
    const { input } = await setup(core);
    task = await api(core)("create", input);
  } finally {
    await core.stop();
  }

  // Simulate the passage of an hour while the isolated profile is offline.
  // Both the plugin's due time and the durable wake-up are past due.
  const store = new Database(join(profile, "plugins", plugin, "data.sqlite"), {
    create: false,
  });
  try {
    store.run("UPDATE automations SET nextAt=1 WHERE id=?", [task.id]);
  } finally {
    store.close();
  }
  const host = new Database(join(profile, "core.sqlite"), { create: false });
  try {
    host.run(
      "UPDATE job_runs SET due_at=1 WHERE plugin=? AND job='tick' AND status='queued'",
      [plugin],
    );
  } finally {
    host.close();
  }

  const recovered = start(profile);
  try {
    const call = api(recovered);
    const result = await ended(recovered, task.id);
    expect(result).toMatchObject({
      active: null,
      nextAt: null,
      paused: false,
      recent: [{ chatId: task.source, status: "completed" }],
    });
    expect(
      (await recovered.conversation("page", { chatId: task.source })).turns,
    ).toHaveLength(2);
    const restarted = await call("restart", { ...ref(result), plan: basePlan });
    expect(restarted.nextAt).toBeGreaterThan(Date.now());
    expect(restarted.recent).toHaveLength(1);
  } finally {
    await recovered.stop();
  }
}, 10000);

test("editing a plan preserves the prompts and outcomes of each previous run", async () => {
  const core = start();
  try {
    const call = api(core);
    const { input } = await setup(core);
    const task = await call("create", {
      ...input,
      plan: { ...basePlan, steps: ["Check", "/fail", "Never"] },
    });
    const run = await call("runNow", ref(task));
    const keys = { id: task.id, runId: run.active.id };
    const finished = await ended(core, task.id);
    const original = [
      { text: "Check", status: "completed" },
      { text: "/fail", status: "failed" },
      { text: "Never", status: "skipped" },
    ];
    expect(await call("history", keys)).toEqual(original);
    const edited = await call("edit", { ...ref(finished), plan: basePlan });
    expect(edited.plan.steps).toEqual(["Review"]);
    expect(await call("history", keys)).toEqual(original);
    await expect(
      call("history", { ...keys, id: "another" }),
    ).rejects.toMatchObject({ code: "not_found" });
  } finally {
    await core.stop();
  }
}, 12000);

test("input requests pause the automation, never approve or submit the next prompt", async () => {
  const core = start();
  try {
    const call = api(core);
    const { input } = await setup(core);
    const task = await call("create", {
      ...input,
      plan: { ...basePlan, steps: ["/ask Confirm", "Do not run"] },
    });
    await call("runNow", ref(task));
    const result = await ended(core, task.id);
    expect(result).toMatchObject({
      paused: true,
      active: null,
      recent: [{ step: 0, status: "failed", error: "input_required" }],
    });
    const { turns } = await core.conversation("page", { chatId: task.source });
    expect(turns).toHaveLength(2);
    expect(turns[1].status).toBe("cancelled");
  } finally {
    await core.stop();
  }
}, 10000);

test("stopping an automation cancels only its own active receipt", async () => {
  const core = start();
  try {
    const call = api(core);
    const { input } = await setup(core);
    const task = await call("create", {
      ...input,
      plan: { ...basePlan, steps: ["/wait", "Never"] },
    });
    await call("runNow", ref(task));
    const page = () => core.conversation("page", { chatId: input.source });
    for (let i = 0; i < 60 && (await page()).turns.length < 2; i++)
      await Bun.sleep(30);
    expect((await page()).turns[1]?.status).toBe("running");
    const [active] = await call("tasks");
    await call("setPaused", { ...ref(active), paused: true });
    expect(await ended(core, task.id)).toMatchObject({
      paused: true,
      recent: [{ status: "cancelled" }],
    });
    expect(
      (await page()).turns.map((t: { status: string }) => t.status),
    ).toEqual(["completed", "cancelled"]);
  } finally {
    await core.stop();
  }
}, 10000);

test("an interrupted submission with no receipt pauses for review without replaying it", async () => {
  const profile = newProfile();
  const core = start(profile);
  let task: { id: string; source: string };
  try {
    const { input } = await setup(core);
    const call = api(core);
    await expect(
      call("create", { ...input, requestId: "proposal:simulated" }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    task = await call("create", input);
  } finally {
    await core.stop();
  }

  // Reproduce the durable state between sending the prompt and saving a receipt.
  const store = new Database(join(profile, "plugins", plugin, "data.sqlite"), {
    create: false,
  });
  try {
    store.run(
      "UPDATE automations SET activeId='interrupted',nextAt=NULL WHERE id=?",
      [task.id],
    );
    store.run(
      `INSERT INTO attempts(id,taskId,chatId,step,total,timezone,startedAt,status,phase)
      VALUES('interrupted',?,?,0,1,'UTC',1,'running','submitting')`,
      [task.id, task.source],
    );
  } finally {
    store.close();
  }
  const recovered = start(profile);
  try {
    await recovered.call("jobs.run", { plugin, job: "tick" });
    expect(await ended(recovered, task.id)).toMatchObject({
      active: null,
      paused: true,
      notice: "outcome_unknown",
      recent: [{ error: "outcome_unknown", status: "failed" }],
    });
    expect(
      (await recovered.conversation("page", { chatId: task.source })).turns,
    ).toHaveLength(1);
    const ticker = async () =>
      (await recovered.call("jobs.list", { plugin })).schedules.find(
        (s: { job: string }) => s.job === "tick",
      );
    for (let i = 0; i < 60 && !(await ticker()).paused; i++)
      await Bun.sleep(20);
    expect(await ticker()).toMatchObject({ paused: true, nextAt: null });
  } finally {
    await recovered.stop();
  }
}, 10000);
