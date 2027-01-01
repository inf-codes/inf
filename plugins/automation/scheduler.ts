import {
  type PluginContext,
  PluginError,
  type Turn,
} from "@inf.codes/plugin-sdk/server";

export type Schedule =
  | { kind: "delay"; minutes: number }
  | { kind: "once"; at: string }
  | { kind: "cron"; expression: string };
export type Plan = {
  title: string;
  steps: string[];
  schedule: Schedule;
  timezone: string;
  target: "source" | "new";
};
export const freehand = "inf.provider-freehand";
export type Agent = {
  provider: string;
  permission?: "full";
  model?: string;
  effort?: string;
  serviceTier?: string;
  promptMode?: "plan";
};
type RunRow = {
  id: string;
  chatId: string;
  step: number;
  total: number;
  timezone: string;
  startedAt: number;
  status: string;
  error: string | null;
};
type TaskRow = {
  id: string;
  version: number;
  source: string;
  projectId: string;
  agent: string;
  plan: string;
  paused: number;
  notice: string | null;
  nextAt: number | null;
  activeId: string | null;
  history: string;
};
type Task = Omit<
  TaskRow,
  "agent" | "plan" | "paused" | "activeId" | "history"
> & {
  agent: Agent;
  plan: Plan;
  paused: boolean;
  active: RunRow | null;
  recent: RunRow[];
};

export function conflict(): never {
  throw new PluginError(
    "revision_conflict",
    "This automation changed. Refresh and try again.",
  );
}

export async function nextAt(
  ctx: PluginContext,
  plan: Pick<Plan, "schedule" | "timezone">,
) {
  const { schedule, timezone } = plan;
  const after = Date.now();
  // Core owns the time zone database. Validate a zone for delays as well,
  // but use elapsed time (not wall clock minutes) for their actual duration.
  const due = await ctx.jobs.next({
    timezone,
    after,
    ...(schedule.kind === "once"
      ? { once: schedule.at }
      : { cron: schedule.kind === "cron" ? schedule.expression : "* * * * *" }),
  });
  return schedule.kind === "delay" ? after + schedule.minutes * 60000 : due;
}

// Read the revision, active run and history in the same SQLite snapshot, so
// a finish concurrent with a list refresh cannot show the run twice.
const projection = `id,version,source,projectId,agent,plan,paused,notice,nextAt,activeId,
    (SELECT json_group_array(json_object(
      'id', id, 'chatId', chatId, 'step', step, 'total', total, 'timezone', timezone,
      'startedAt', startedAt, 'status', status, 'error', error))
      FROM (SELECT * FROM attempts WHERE taskId=t.id ORDER BY rowid DESC LIMIT 10)) AS history
    FROM automations t WHERE archived=0`;

function decode({
  agent,
  plan,
  paused,
  activeId,
  history: raw,
  ...rest
}: TaskRow): Task {
  const history: RunRow[] = JSON.parse(raw);
  return {
    ...rest,
    agent: JSON.parse(agent),
    plan: JSON.parse(plan),
    paused: !!paused,
    active: history.find((r) => r.id === activeId) ?? null,
    recent: history.filter((r) => r.status !== "running"),
  };
}

export async function getTask(ctx: PluginContext, id: string) {
  const row = await ctx.db.get<TaskRow>({
    sql: `SELECT ${projection} AND id=?`,
    params: [id],
  });
  if (!row) throw new PluginError("not_found", "Automation not found");
  return decode(row);
}

export async function listTasks(ctx: PluginContext) {
  const tasks: Task[] = [];
  let before = Number.MAX_SAFE_INTEGER;
  // Keep reads below the SDK's 1 MiB batch limit even with large UTF-8 prompts.
  for (;;) {
    const rows = await ctx.db.all<TaskRow & { cursor: number }>({
      sql: `SELECT t.rowid AS cursor, ${projection} AND t.rowid<? ORDER BY t.rowid DESC LIMIT 6`,
      params: [before],
    });
    for (const { cursor, ...row } of rows) {
      tasks.push(decode(row));
      before = cursor;
    }
    if (rows.length < 6) return tasks;
  }
}

// A wake-up carries no prompt or credentials, only a timestamp. A transferred,
// duplicated or stale job can do nothing but check this computer's own queue.
// The periodic worker recovers missed wake-ups, including a crash between the
// plugin DB commit and jobs.enqueue.
export async function wake(ctx: PluginContext, dueAt?: number) {
  if (dueAt === undefined) return ctx.jobs.run({ job: "tick" });
  return ctx.jobs.enqueue({
    job: "tick",
    dueAt,
    operationId: `automation/tick/${dueAt}`,
  });
}

// Arm recovery before claiming work. Sleeping and empty queues use durable
// one-off wakes instead of accumulating an idle job every minute.
export function arm(ctx: PluginContext) {
  return ctx.jobs.pause({ job: "tick", paused: false });
}

export async function claim(ctx: PluginContext, task: Task, manual = false) {
  const now = Date.now();
  if (!manual && (task.paused || task.nextAt === null || task.nextAt > now))
    return false;
  const { id, version, source, plan } = task;
  const next =
    manual && task.nextAt !== null && task.nextAt > now ? task.nextAt : null;
  const [change] = await ctx.db.batch({
    statements: [
      {
        sql: `UPDATE automations SET version=version+1, activeId=lower(hex(randomblob(16))),
      nextAt=?, notice=NULL, stopping=0 WHERE id=? AND version=? AND activeId IS NULL AND archived=0`,
        params: [next, id, version],
      },
      {
        sql: `INSERT INTO attempts(id,taskId,chatId,step,total,timezone,startedAt,status,phase,steps)
      SELECT activeId,id,?,0,?,?,?,'running','pending',json_extract(plan,'$.steps')
      FROM automations WHERE id=? AND changes()=1`,
        params: [source, plan.steps.length, plan.timezone, now, id],
      },
    ],
  });
  return !!change.changes;
}

type Attempt = Pick<RunRow, "id" | "chatId" | "step" | "total"> & {
  taskId: string;
  stopping: number;
  source: string;
  workspaceId: string;
  plan: string;
  agent: string;
  turnId: string | null;
  phase: "pending" | "submitting" | "submitted";
};

async function finish(
  ctx: PluginContext,
  run: Attempt,
  status: "completed" | "failed" | "cancelled",
  error: string | null = null,
) {
  const plan: Plan = JSON.parse(run.plan);
  const due = plan.schedule.kind === "cron" ? await nextAt(ctx, plan) : null;
  await ctx.db.batch({
    statements: [
      {
        sql: `UPDATE attempts SET status=?,error=? WHERE id=? AND status='running'`,
        params: [status, error, run.id],
      },
      {
        sql: `UPDATE automations SET version=version+1,activeId=NULL,stopping=0,
      paused=CASE WHEN ?='completed' THEN paused ELSE 1 END,notice=?,
      nextAt=CASE WHEN ? IS NOT NULL THEN ? WHEN nextAt>? THEN nextAt ELSE NULL END
      WHERE id=? AND activeId=?`,
        params: [status, error, due, due, Date.now(), run.taskId, run.id],
      },
    ],
  });
}

async function submit(ctx: PluginContext, run: Attempt, previous?: Turn) {
  const agent: Agent = JSON.parse(run.agent);
  const isFreehand = agent.provider === freehand;
  if (isFreehand && agent.permission !== "full")
    throw new PluginError("permission_denied", "Freehand access not granted");
  const plan: Plan = JSON.parse(run.plan);
  const step = previous ? run.step + 1 : 0;
  // Any crash after this transition and before the durable receipt requires
  // review. Never repeat a turn that the provider may already have seen.
  const { changes } = await ctx.db.run({
    sql: `UPDATE attempts SET step=?,phase='submitting',turnId=NULL
      WHERE id=? AND EXISTS(SELECT 1 FROM automations WHERE activeId=? AND stopping=0)`,
    params: [step, run.id, run.id],
  });
  if (!changes) return finish(ctx, run, "cancelled");
  const source = await ctx.chats.get({ chatId: run.source });
  if (source.archived || source.workspaceId !== run.workspaceId)
    throw new PluginError("source_unavailable", "Source chat unavailable");
  if (
    !(await ctx.providers.list()).some(
      (p) => p.id === agent.provider && p.configured && p.enabled,
    )
  )
    throw new PluginError(
      "provider_unavailable",
      "Source provider unavailable",
    );
  let chat = source;
  if (plan.target === "new") {
    if (!previous) {
      chat = await ctx.chats.create({
        workspaceId: source.workspaceId,
        title: plan.title,
        operationId: `automation/${run.id}`,
      });
      await ctx.db.run({
        sql: "UPDATE attempts SET chatId=? WHERE id=?",
        params: [chat.id, run.id],
      });
      // The automation's Freehand grant never applies to manual messages.
      if (!isFreehand)
        await ctx.rpc.call({
          plugin: "inf.conversation",
          method: "setProvider",
          params: {
            chatId: chat.id,
            providerId: agent.provider,
            model: agent.model,
            expectedRevision: 0,
          },
        });
    } else chat = await ctx.chats.get({ chatId: run.chatId });
  }
  const chatId = chat.id;
  const last = await ctx.turns.last({ chatId });
  if (
    chat.archived ||
    chat.workspaceId !== run.workspaceId ||
    (previous && last?.id !== previous.id) ||
    (!previous && plan.target === "new" && last)
  )
    throw new PluginError("context_changed", "Chat context changed");
  if (
    last?.status === "running" ||
    last?.status === "waiting_for_input" ||
    (await ctx.turns.queued({ chatId })).length
  )
    throw new PluginError("chat_busy", "Destination busy");
  if (
    !(await ctx.db.get({
      sql: "SELECT 1 FROM automations WHERE activeId=? AND stopping=0",
      params: [run.id],
    }))
  )
    return finish(ctx, run, "cancelled");
  const receipt = await ctx.turns.start({
    chatId,
    providerId: agent.provider,
    model: agent.model,
    effort: agent.effort,
    serviceTier: agent.serviceTier,
    promptMode: agent.promptMode,
    permission: isFreehand ? "full" : "read-only",
    text: plan.steps[step],
    expectedLastTurnId: last?.id ?? null,
    expectedChatRevision: chat.revision,
    operationId: `automation/${run.id}/${step}`,
  });
  await ctx.db.run({
    sql: "UPDATE attempts SET phase='submitted',turnId=?,checkedAt=? WHERE id=?",
    params: [receipt.id, Date.now(), run.id],
  });
}

async function progress(ctx: PluginContext, run: Attempt) {
  if (run.phase === "submitting")
    return finish(ctx, run, "failed", "outcome_unknown");
  if (run.stopping) {
    if (run.turnId) {
      const turn = await ctx.turns.get({ turnId: run.turnId });
      if (
        turn.status === "queued" ||
        turn.status === "waiting_for_input" ||
        turn.status === "running"
      )
        await ctx.turns.cancel({ turnId: turn.id });
    }
    return finish(ctx, run, "cancelled");
  }
  if (run.phase === "pending") return submit(ctx, run);
  if (!run.turnId) return finish(ctx, run, "failed", "missing_receipt");
  const turn = await ctx.turns.get({ turnId: run.turnId });
  if (turn.chatId !== run.chatId)
    return finish(ctx, run, "failed", "context_changed");
  if (turn.status === "running" || turn.status === "queued") {
    await ctx.db.run({
      sql: "UPDATE attempts SET checkedAt=? WHERE id=?",
      params: [Date.now(), run.id],
    });
    return;
  }
  if (turn.status === "waiting_for_input") {
    await ctx.turns.cancel({ turnId: turn.id });
    return finish(ctx, run, "failed", "input_required");
  }
  if (turn.status === "cancelled") return finish(ctx, run, "cancelled");
  if (turn.status !== "completed")
    return finish(ctx, run, "failed", turn.status);
  if (run.step + 1 === run.total) return finish(ctx, run, "completed");
  return submit(ctx, run, turn);
}

// Core serializes executions of the same job. Work in small batches to stay
// within the SDK's call budget, giving the least recently checked runs priority.
export async function tick(ctx: PluginContext) {
  await arm(ctx);
  const due = await ctx.db.all<{ id: string }>({
    sql: `SELECT id FROM automations WHERE archived=0 AND paused=0 AND activeId IS NULL AND nextAt<=?
      ORDER BY nextAt LIMIT 6`,
    params: [Date.now()],
  });
  for (const { id } of due) {
    try {
      await claim(ctx, await getTask(ctx, id));
    } catch (error) {
      if (!(error instanceof PluginError && error.code === "not_found"))
        throw error;
    }
  }
  const runs = await ctx.db.all<Attempt>({
    sql: `SELECT r.id,r.taskId,r.chatId,r.step,r.total,r.phase,r.turnId,
        t.stopping,t.source,t.workspaceId,t.plan,t.agent
      FROM attempts r JOIN automations t ON r.id=t.activeId
      WHERE r.status='running' ORDER BY t.stopping DESC,r.checkedAt,r.startedAt LIMIT 6`,
  });
  for (const run of runs) {
    try {
      await progress(ctx, run);
    } catch (error) {
      await finish(
        ctx,
        run,
        "failed",
        error instanceof PluginError ? error.code : "automation_failed",
      );
    }
  }
  if (
    due.length === 6 ||
    (await ctx.db.get({
      sql: "SELECT 1 FROM automations WHERE activeId IS NOT NULL LIMIT 1",
    }))
  ) {
    await wake(ctx, (Math.floor(Date.now() / 1000) + 1) * 1000);
  } else {
    const next = await ctx.db.get<{ nextAt: number }>({
      sql: `SELECT nextAt FROM automations WHERE archived=0 AND paused=0 AND nextAt IS NOT NULL
        ORDER BY nextAt LIMIT 1`,
    });
    if (!next || (await wake(ctx, next.nextAt)).status === "queued")
      await ctx.jobs.pause({ job: "tick", paused: true });
  }
  return { checked: runs.length };
}
