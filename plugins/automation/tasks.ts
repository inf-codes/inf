import {
  type Input,
  integer,
  type PluginContext,
  PluginError,
  type Turn,
  text,
} from "@inf.codes/plugin-sdk/server";
import {
  type Agent,
  arm,
  claim,
  conflict,
  freehand,
  getTask,
  listTasks,
  nextAt,
  type Plan,
  type Schedule,
  tick,
  wake,
} from "./scheduler.ts";

function invalid(message: string): never {
  throw new PluginError("invalid_params", message);
}

function object(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalid("Expected an object");
  return value as Input;
}

function schedule(raw: unknown): Schedule {
  const value = object(raw);
  switch (value.kind) {
    case "delay": {
      const minutes = integer(value, "minutes");
      if (minutes < 1 || minutes > 525600)
        invalid("Choose a delay between 1 minute and 1 year");
      return { kind: "delay", minutes };
    }
    case "once": {
      const at = text(value, "at");
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(at))
        invalid("Expected a local date and time");
      return { kind: "once", at };
    }
    case "cron": {
      const expression = text(value, "expression").trim();
      if (expression.length > 128 || expression.split(/\s+/).length !== 5)
        invalid("Expected a five-field cron");
      return { kind: "cron", expression };
    }
    default:
      invalid("Unknown schedule");
  }
}

export function parsePlan(raw: unknown): Plan {
  const input = object(raw);
  const title = text(input, "title").trim();
  const timezone = text(input, "timezone");
  if (
    Array.from(title).length > 80 ||
    /\p{Cc}/u.test(title) ||
    timezone.length > 128
  )
    invalid("Invalid title or time zone");
  const target = input.target;
  if (target !== "new" && target !== "source") invalid("Unknown destination");
  if (
    !Array.isArray(input.steps) ||
    !input.steps.length ||
    input.steps.length > 8
  )
    invalid("Provide 1 to 8 steps");
  const steps = input.steps.map((step: unknown) => {
    if (
      typeof step !== "string" ||
      !step.trim() ||
      /\p{Cc}/u.test(step.replace(/[\n\t\r]/g, "")) ||
      Array.from(step).length > 4096
    )
      invalid("Each prompt must contain 1 to 4096 characters");
    return step;
  });
  return { title, steps, timezone, target, schedule: schedule(input.schedule) };
}

export function parseDraft(raw: unknown) {
  const draft = object(raw);
  if (
    Object.keys(draft).length !== 5 ||
    Object.keys(object(draft.schedule)).length !== 2
  )
    invalid("Only supply the draft fields and one schedule.");
  return parsePlan(draft);
}

async function sourceTurn(
  ctx: PluginContext,
  chatId: string,
  turnId?: string,
): Promise<Turn> {
  if (turnId) {
    const turn = await ctx.turns.get({ turnId });
    if (turn.chatId !== chatId || turn.status !== "completed")
      invalid("Choose a completed turn from this chat");
    return turn;
  }
  const last = await ctx.turns.last({ chatId });
  if (!last) invalid("Choose a chat with a completed agent reply");
  if (last.status === "completed") return last;
  let beforeTurnId: string = last.id;
  for (let page = 0; page < 10; page++) {
    const { turns, hasMore } = await ctx.messages.page({
      chatId,
      beforeTurnId,
      limit: 30,
    });
    const turn = turns.reverse().find((t) => t.status === "completed");
    if (turn) return turn;
    if (!hasMore || !turns.length) break;
    beforeTurnId = turns[turns.length - 1].id;
  }
  invalid("Choose a chat with a completed agent reply");
}

export async function create(ctx: PluginContext, input: Input) {
  const requestId = text(input, "requestId");
  if (requestId.length > 128) invalid("Invalid request ID");
  const proof = requestId.startsWith("proposal:") ? text(input, "proof") : null;
  const source = text(input, "source");
  const turnId = input.turnId === undefined ? undefined : text(input, "turnId");
  const draft = parsePlan(input.plan);
  const freehandFullAccess = input.freehandFullAccess === true;
  const request = JSON.stringify({
    source,
    turnId,
    draft,
    ...(freehandFullAccess && { freehandFullAccess }),
  });
  const read = async () => {
    const row = await ctx.db.get<{
      id: string;
      request: string;
      archived: number;
    }>({
      sql: "SELECT id, request, archived FROM automations WHERE requestId=?",
      params: [requestId],
    });
    if (!row) return null;
    if (row.request !== request || row.archived)
      throw new PluginError("operation_conflict", "Request ID already used");
    return getTask(ctx, row.id);
  };
  const existing = await read();
  if (existing) return existing;
  const chat = await ctx.chats.get({ chatId: source });
  const workspace = (await ctx.workspaces.list()).find(
    (w) => w.id === chat.workspaceId,
  );
  if (!workspace || chat.archived) invalid("Source chat is unavailable");
  const turn = await sourceTurn(ctx, source, turnId);
  const isFreehand = turn.providerId === freehand;
  if (isFreehand && !freehandFullAccess)
    invalid("Allow Freehand full access for every run of this task.");
  if (!isFreehand && freehandFullAccess)
    invalid("Choose a completed Freehand turn for Freehand access.");
  if (
    !(await ctx.providers.list()).some(
      (p) => p.id === turn.providerId && p.enabled && p.configured,
    )
  )
    invalid("Configure the source provider first");
  // Never inherit a turn's access mode. Freehand requires its own consent
  // for this task, separate from the plan a model can propose.
  const agent: Agent = isFreehand
    ? { provider: freehand, permission: "full" }
    : {
        provider: turn.providerId,
        model: turn.model ?? undefined,
        effort: turn.effort ?? undefined,
        serviceTier: turn.serviceTier ?? undefined,
        promptMode: turn.promptMode ?? undefined,
      };
  const due = await nextAt(ctx, draft);
  await arm(ctx);
  const { changes } = await ctx.db.run({
    sql: `INSERT INTO automations(id,requestId,request,source,workspaceId,projectId,agent,plan,nextAt)
      SELECT lower(hex(randomblob(16))),?,?,?,?,?,?,?,?
      WHERE ? IS NULL OR EXISTS(
        SELECT 1 FROM proposals WHERE source=? AND turnId=? AND proof=? AND dismissed=0
      ) ON CONFLICT(requestId) DO NOTHING`,
    params: [
      requestId,
      request,
      source,
      workspace.id,
      workspace.projectId,
      JSON.stringify(agent),
      JSON.stringify(draft),
      due,
      proof,
      source,
      turnId ?? null,
      proof,
    ],
  });
  if (changes) await wake(ctx, due);
  return (await read()) ?? conflict();
}

async function change(ctx: PluginContext, action: string, input: Input) {
  const id = text(input, "id");
  const version = integer(input, "version");
  const task = await getTask(ctx, id);
  if (task.version !== version) conflict();
  if (task.active && (action !== "setPaused" || input.paused !== true))
    throw new PluginError("busy", "Stop the active run first");
  const guard = "WHERE id=? AND version=? AND archived=0";
  if (action === "archive") {
    const { changes } = await ctx.db.run({
      sql: `UPDATE automations SET archived=1,paused=1,nextAt=NULL,version=version+1 ${guard}`,
      params: [id, version],
    });
    if (!changes) conflict();
    return { id, archived: true };
  }
  if (action === "runNow") {
    await arm(ctx);
    if (!(await claim(ctx, task, true))) conflict();
    await wake(ctx);
    return getTask(ctx, id);
  }

  let due = task.nextAt;
  let draft = task.plan;
  let paused = task.paused;
  if (action === "setPaused") {
    if (typeof input.paused !== "boolean") invalid("Expected paused flag");
    paused = input.paused;
    if (!paused) {
      if (draft.schedule.kind === "cron") due = await nextAt(ctx, draft);
      else if (due === null || due <= Date.now())
        invalid("Choose a new date before resuming");
    }
  } else {
    draft = parsePlan(input.plan);
    due = await nextAt(ctx, draft);
    if (action === "restart") paused = false;
  }
  if (!paused) await arm(ctx);
  const { changes } = await ctx.db.run({
    sql: `UPDATE automations SET plan=?,nextAt=?,paused=?,stopping=?,notice=NULL,version=version+1 ${guard}`,
    params: [
      JSON.stringify(draft),
      due,
      +paused,
      task.active ? 1 : 0,
      id,
      version,
    ],
  });
  if (!changes) conflict();
  if (task.active) await wake(ctx);
  else if (!paused && due !== null) await wake(ctx, due);
  return getTask(ctx, id);
}

// Old replies may contain a redacted draft instead of a tool result. Treat
// the payload as editable input only. Read the origin and receipt on the
// computer that owns the chat, without writing or issuing a review proof.
async function previewDraft(ctx: PluginContext, input: Input) {
  const plan = parseDraft(input.draft);
  const source = text(input, "source");
  const turnId = text(input, "turnId");
  const turn = await sourceTurn(ctx, source, turnId);
  if (
    turn.initiator?.split("/").includes("inf.automation") ||
    (await ctx.db.get({
      sql: "SELECT 1 FROM proposals WHERE turnId=?",
      params: [turnId],
    }))
  )
    invalid("This turn cannot supply a message draft");
  const agent = { provider: turn.providerId, model: turn.model };
  const saved = await ctx.db.get<{ plan: string }>({
    sql: "SELECT plan FROM automations WHERE source=? AND requestId=?",
    params: [source, `message:${turnId}`],
  });
  if (saved) return { plan: JSON.parse(saved.plan), agent, created: true };
  if (plan.timezone === "local") plan.timezone = text(input, "timezone");
  await nextAt(ctx, plan);
  return { plan, agent, created: false };
}

export function registerAutomations(ctx: PluginContext) {
  ctx.jobs.register("tick", () => tick(ctx));
  ctx.rpc.handle("preview", async (input) => {
    if (input.draft !== undefined) return previewDraft(ctx, input);
    return {
      nextAt: await nextAt(ctx, {
        schedule: schedule(input.schedule),
        timezone: text(input, "timezone"),
      }),
    };
  });
  ctx.rpc.handle("tasks", () => listTasks(ctx));
  ctx.rpc.handle("history", async (input) => {
    const run = await ctx.db.get<{
      steps: string | null;
      step: number;
      status: "running" | "failed" | "cancelled" | "completed";
    }>({
      sql: "SELECT steps,step,status FROM attempts WHERE taskId=? AND id=?",
      params: [text(input, "id"), text(input, "runId")],
    });
    if (!run) throw new PluginError("not_found", "Automation run not found");
    // Only active plans were immutable when the history migration ran.
    // Never reconstruct an older completed run from a potentially edited plan.
    if (run.steps === null)
      throw new PluginError(
        "history_unavailable",
        "No prompt snapshot for this run",
      );
    const prompts: string[] = JSON.parse(run.steps);
    return prompts.map((text, index) => {
      if (index < run.step) return { text, status: "completed" };
      if (index === run.step) return { text, status: run.status };
      return { text, status: run.status === "running" ? "pending" : "skipped" };
    });
  });
  ctx.rpc.handle("create", (input) => {
    if (text(input, "requestId").startsWith("proposal:"))
      invalid("Reserved request ID");
    return create(ctx, input);
  });
  for (const action of ["edit", "restart", "setPaused", "runNow", "archive"])
    ctx.rpc.handle(action, (input) => change(ctx, action, input));
}
