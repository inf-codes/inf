import {
  type Chat,
  type Input,
  integer,
  text,
} from "@inf.codes/plugin-sdk/server";
import {
  type Call,
  fail,
  freehand,
  providers,
  random,
  type State,
} from "./contract.ts";
import { tokens } from "./mentions.ts";
import { checkTarget, type Progress, runOn } from "./workers.ts";

const TTL = 60 * 60 * 1000;
const control = "inf.inf-control";

export function contextRef(id: string) {
  return { plugin: control, id };
}

type Step = {
  mention: string;
  offset: number;
  providerId: string;
  model?: string;
  device?: { mention: string; offset: number; id: string; fingerprint: string };
};

export type Stage = {
  taskId: string;
  routeId: string;
  position: number;
  sourceTurn: string;
  reportKey: string;
  title: string;
  peer: string | null;
  fingerprint: string | null;
};

type Route = {
  id: string;
  chatId: string;
  providerId: string;
  prompt: string;
  steps: string;
  expiresAt: number;
  position: number;
  previous: string | null;
};

function readStep(raw: unknown, handles: Map<number, string>): Step {
  function token(item: Input) {
    const offset = integer(item, "offset");
    const mention = text(item, "mention");
    if (mention.length > 193 || handles.get(offset) !== mention)
      fail("Select an agent from the composer again.");
    handles.delete(offset);
    return { mention, offset };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    fail("Invalid selection");
  const item = raw as Input;
  const providerId = text(item, "providerId");
  const model = item.model === undefined ? undefined : text(item, "model");
  const step: Step = { ...token(item), providerId, model };
  if (item.device !== undefined) {
    if (!item.device || typeof item.device !== "object")
      fail("Invalid computer");
    const device = item.device as Input;
    step.device = {
      ...token(device),
      id: text(device, "id"),
      fingerprint: text(device, "fingerprint"),
    };
  }
  return step;
}

// Only the composer can issue a ticket. It contains no executable instructions.
// A lost receipt, queued send or retry must address exactly the same selection.
export async function prepare(s: State, input: Input) {
  const { ctx, policy, session } = s;
  const chatId = text(input, "chatId");
  const operationId = text(input, "operationId");
  const providerId = text(input, "providerId");
  const prompt = text(input, "text");
  if (
    !Array.isArray(input.steps) ||
    !input.steps.length ||
    input.steps.length > 8 ||
    [...prompt].length > 4096 ||
    operationId.length > 192
  )
    fail("Invalid delegation");
  const handles = new Map(
    tokens(prompt).map(({ start, end }) => [start, prompt.slice(start, end)]),
  );
  const steps = input.steps.map((raw) => readStep(raw, handles));
  for (const [i, step] of steps.entries()) {
    const next = steps[i + 1]?.offset ?? prompt.length;
    if (
      (i && steps[i - 1].offset >= step.offset) ||
      (step.device &&
        (step.device.offset >= next || (i && step.device.offset < step.offset)))
    )
      fail("Choose a computer after each agent.");
  }
  const plan = JSON.stringify(steps);
  const old = async () => {
    const row = await ctx.db.get<{ id: string; same: number }>({
      sql: "SELECT id,providerId=? AND prompt=? AND steps=? AND session=? AND epoch=? AND expiresAt>? AS same FROM routes WHERE chatId=? AND operationId=?",
      params: [
        providerId,
        prompt,
        plan,
        session,
        policy.epoch,
        Date.now(),
        chatId,
        operationId,
      ],
    });
    if (row && !row.same)
      fail(
        "This request changed or expired. Edit the message before sending again.",
        "operation_conflict",
      );
    return row && { id: row.id };
  };
  const existing = await old();
  if (existing) return existing;
  if (!policy.quota)
    fail("Agent messaging is off in Inf Control settings.", "messaging_off");
  if (policy.quota > 0 && policy.quota < steps.length * 2)
    fail(
      "Increase the Inf Control message limit or mention fewer agents.",
      "task_limit",
    );
  const source = await ctx.chats.get({ chatId });
  if (source.archived) fail("Restore this chat before sending.");
  if (
    providerId === freehand ||
    providerId === "inf.provider-notes" ||
    !(await providers(ctx)).some((p) => p.id === providerId)
  )
    fail("Choose a configured agent to delegate.", "provider_unavailable");
  const checked = new Set<string>();
  const peers = steps.some((step) => step.device) ? await ctx.peers.list() : [];
  for (const step of steps) {
    const key = JSON.stringify([
      step.providerId,
      step.model,
      step.device?.id,
      step.device?.fingerprint,
    ]);
    if (checked.has(key)) continue;
    checked.add(key);
    if (step.device) {
      const { id, fingerprint } = step.device;
      const peer = peers.find(
        (p) => p.deviceId === id && p.fingerprint === fingerprint,
      );
      if (!peer?.online)
        fail("The selected computer is offline or has changed.");
      await ctx.peers.call({
        deviceId: id,
        fingerprint,
        params: {
          action: "check",
          providerId: step.providerId,
          model: step.model,
        },
      });
    } else await checkTarget(s, step);
  }
  const id = await random(ctx);
  const created = await ctx.db.run({
    sql: "INSERT INTO routes VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(chatId,operationId) DO NOTHING",
    params: [
      id,
      chatId,
      operationId,
      providerId,
      prompt,
      plan,
      session,
      policy.epoch,
      Date.now() + TTL,
    ],
  });
  return created.changes ? { id } : await old();
}

export function stageFor(s: State, taskId: string) {
  return s.ctx.db.get<Stage>({
    sql: "SELECT * FROM stages WHERE taskId=?",
    params: [taskId],
  });
}

// Initial coordinator turns get a random route key. A subsequent turn must
// have the separate, private receipt for a completed stage of this same route.
async function route(
  s: State,
  key: string,
  chatId: string,
  providerId: string,
) {
  const row = await s.ctx.db.get<Route>({
    sql: "SELECT r.*,coalesce(t.position+1,0) AS position,t.taskId AS previous FROM routes r LEFT JOIN stages t ON t.routeId=r.id AND t.reportKey=? WHERE (r.id=? OR t.reportKey=?) AND r.chatId=? AND r.providerId=? AND r.session=? AND r.epoch=? AND r.expiresAt>?",
    params: [
      key,
      key,
      key,
      chatId,
      providerId,
      s.session,
      s.policy.epoch,
      Date.now(),
    ],
  });
  if (!row)
    fail(
      "This assignment has expired or was stopped. Check tasks.",
      "task_closed",
    );
  const steps = JSON.parse(row.steps) as Step[];
  return { ...row, steps, step: steps[row.position] };
}

// A mention may refer to a previous assignment. Only expose the last match
// in this chat and activation. An explicit device also pins the lookup.
async function recent(s: State, request: Awaited<ReturnType<typeof route>>) {
  if (request.previous || request.steps.length !== 1) return;
  const { providerId, model, device } = request.steps[0];
  return s.ctx.db.get<Stage & { status: string; result: string | null }>({
    sql: `SELECT t.*,CASE WHEN c.stopped=1 THEN 'stopped' ELSE d.status END AS status,
      CASE WHEN c.stopped=0 THEN f.text END AS result FROM stages t
      JOIN routes r ON t.routeId=r.id JOIN deliveries d ON d.taskId=t.taskId AND d.assignment=1
      JOIN chains c ON c.id=d.chainId
      LEFT JOIN deliveries f ON f.taskId=t.taskId AND f.final=1 AND f.assignment=0 AND f.status IN ('admitted','completed')
      WHERE r.chatId=? AND r.id<>? AND r.providerId=? AND r.session=? AND r.epoch=? AND r.expiresAt>?
      AND d.providerId=? AND (? IS NULL OR d.model=?) AND (? IS NULL OR (t.peer=? AND t.fingerprint=?))
      ORDER BY d.seq DESC LIMIT 1`,
    params: [
      request.chatId,
      request.id,
      request.providerId,
      s.session,
      s.policy.epoch,
      Date.now(),
      providerId,
      model ?? null,
      model ?? null,
      device?.id ?? null,
      device?.id ?? null,
      device?.fingerprint ?? null,
    ],
  });
}

async function verifyPrompt(s: Call, request: Pick<Route, "prompt">) {
  const { messages } = await s.ctx.messages.page({
    chatId: s.origin.chatId,
    limit: 1,
  });
  if (
    !messages.some(
      (m) =>
        m.turnId === s.origin.tool?.turnId &&
        m.role === "user" &&
        m.text === request.prompt,
    )
  )
    fail("This message no longer matches the selected agents.", "not_assigned");
}

// The coordinator decides whether the user meant "any news from @Astra?"
// or a fresh assignment. A status check never starts another model.
export async function assignmentStatus(s: Call) {
  const { origin, ctx } = s;
  const tool = origin.tool ?? fail("Missing turn");
  const request = await route(
    s,
    tool.contextRef ?? fail("Missing selection"),
    origin.chatId,
    tool.providerId,
  );
  const task = await recent(s, request);
  if (!task)
    fail("There is no matching assignment in this chat.", "not_assigned");
  await verifyPrompt(s, request);
  const check = await ctx.db.run({
    sql: `INSERT INTO status_checks SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM stages WHERE sourceTurn=? OR routeId=?)
      ON CONFLICT(turnId) DO UPDATE SET taskId=excluded.taskId WHERE taskId=excluded.taskId`,
    params: [tool.turnId, task.taskId, tool.turnId, request.id],
  });
  if (!check.changes)
    fail("A different step was already selected.", "not_assigned");
  if (task.status !== "admitted")
    return { status: task.status, result: task.result ?? undefined };
  const progress = await runOn<Progress>(s, task, { action: "poll" }).catch(
    () => null,
  );
  return {
    status:
      progress?.status === "completed"
        ? "returning"
        : (progress?.status ?? "pending"),
    automaticReport: true,
  };
}

export async function context(s: State, input: Input) {
  const key = text(input, "contextRef");
  const chatId = text(input, "chatId");
  const providerId = text(input, "providerId");
  const worker = await s.ctx.db.get<{ taskId: string }>({
    sql: "SELECT taskId FROM workers WHERE token=? AND worker=? AND providerId=? AND session=? AND epoch=? AND expiresAt>?",
    params: [key, chatId, providerId, s.session, s.policy.epoch, Date.now()],
  });
  if (worker)
    return {
      text: JSON.stringify({
        role: "worker",
        task: worker.taskId,
        automaticReport: true,
      }),
    };
  const request = await route(s, key, chatId, providerId);
  const previous =
    request.previous &&
    (await s.ctx.db.get<{ status: string }>({
      sql: "SELECT d.status FROM deliveries d JOIN chains c ON d.chainId=c.id WHERE d.taskId=? AND d.assignment=1 AND c.stopped=0",
      params: [request.previous],
    }));
  if (request.previous && !previous)
    fail("This assignment has stopped.", "task_closed");
  const failed = previous && previous.status !== "completed";
  const last = await recent(s, request);
  const data = {
    role: "coordinator",
    recentAssignment: last
      ? { title: last.title, status: last.status }
      : undefined,
    steps: request.steps.map(({ mention, device }) => ({
      agent: mention,
      computer: device?.mention,
    })),
    next: request.step && !failed ? request.position + 1 : null,
    failed: failed || undefined,
    previousTask: request.previous,
  };
  const prompt = request.previous ? request.prompt : undefined;
  const full = JSON.stringify({ ...data, originalRequest: prompt });
  return { text: [...full].length <= 3900 ? full : JSON.stringify(data) };
}

export async function startStage(
  s: Call,
  previous?: { taskId: string; final: number; chainId: string } | null,
) {
  const { ctx, origin, args } = s;
  const tool = origin.tool ?? fail("Missing turn");
  const key = tool.contextRef ?? fail("Missing selection");
  const r = await route(s, key, origin.chatId, tool.providerId);
  if (!r.previous) await verifyPrompt(s, r);
  const step = r.step;
  if (
    !step ||
    (previous?.taskId ?? null) !== r.previous ||
    (previous && !previous.final)
  )
    fail("No further agent is assigned to this turn.", "not_assigned");
  if (
    args.worktree ||
    (args.project && args.project !== "current") ||
    (args.provider &&
      ![
        step.providerId,
        step.providerId.replace(/^inf\.provider-/, ""),
      ].includes(args.provider)) ||
    (args.model && args.model !== step.model)
  )
    fail(
      "Use start with title and message only. The composer already selected the target.",
    );
  const source = await ctx.chats.get({ chatId: origin.chatId });
  const taskId = await random(ctx);
  const stage: Stage = {
    taskId,
    routeId: r.id,
    position: r.position,
    sourceTurn: tool.turnId,
    reportKey: await random(ctx),
    title: text(args, "title").trim(),
    peer: step.device?.id ?? null,
    fingerprint: step.device?.fingerprint ?? null,
  };
  const claim = await ctx.db.run({
    sql: "INSERT INTO stages SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM status_checks WHERE turnId=?) ON CONFLICT DO NOTHING",
    params: [
      taskId,
      r.id,
      r.position,
      tool.turnId,
      stage.reportKey,
      stage.title,
      stage.peer,
      stage.fingerprint,
      tool.turnId,
    ],
  });
  if (!claim.changes)
    fail("This step was already assigned. Wait for the report.", "task_closed");
  const target = await runOn<Chat>(s, stage, {
    action: "open",
    title: stage.title,
    coordinator: source.id,
    providerId: step.providerId,
    model: step.model,
    expiresAt: r.expiresAt,
  });
  return {
    stage,
    target,
    agent: {
      providerId: step.providerId,
      model: step.model,
      previousTurn: null,
    },
  };
}

export async function recordReport(s: Call) {
  const { ctx, origin, args } = s;
  const tool = origin.tool ?? fail("Missing turn");
  if (!args.final)
    fail(
      "Return the result in your final answer. Inf will deliver it automatically.",
      "not_assigned",
    );
  const saved = await ctx.db.run({
    sql: "UPDATE workers SET report=? WHERE token=? AND worker=? AND (turnId IS NULL OR turnId=?) AND (? IS NULL OR taskId=?) AND session=? AND epoch=? AND expiresAt>? AND report IS NULL",
    params: [
      text(args, "message"),
      tool.contextRef ?? null,
      origin.chatId,
      tool.turnId,
      args.task ?? null,
      args.task ?? null,
      s.session,
      s.policy.epoch,
      Date.now(),
    ],
  });
  if (!saved.changes) fail("This worker cannot report again.", "not_assigned");
  return { status: "recorded" };
}

// Views need handles and navigation targets, never ticket IDs, fingerprints,
// private prompts or the contents of another computer's chats.
export async function relations(s: State, input: Input) {
  const { ctx } = s;
  const chatId = text(input, "chatId");
  const parent = await ctx.db.get<{ coordinator: string; owner: string }>({
    sql: "SELECT coordinator,owner FROM workers WHERE worker=? AND owner!='local'",
    params: [chatId],
  });
  const rows = await ctx.db.all<
    Stage & { steps: string; worker: string | null; replyTurn: string | null }
  >({
    sql: `SELECT t.*,r.steps,a.worker,d.turnId AS replyTurn FROM routes r JOIN stages t ON t.routeId=r.id
      LEFT JOIN assignments a ON a.taskId=t.taskId LEFT JOIN deliveries d ON d.taskId=a.taskId AND d.assignment=0
      WHERE r.chatId=? ORDER BY t.rowid DESC LIMIT 256`,
    params: [chatId],
  });
  const peers =
    parent || rows.some((r) => r.peer) ? await ctx.peers.list() : [];
  function verified(id: string | null, fingerprint: string | null) {
    return peers.find((p) => p.deviceId === id && p.fingerprint === fingerprint)
      ?.deviceId;
  }
  const [id, fingerprint] = parent ? JSON.parse(parent.owner) : [];
  const from = verified(id, fingerprint);
  const routes = new Map<
    string,
    {
      turns: string[];
      steps: (Pick<Step, "providerId" | "model" | "mention" | "offset"> & {
        computer?: string;
      })[];
    }
  >();
  const tasks = rows.map((row) => {
    const route = routes.get(row.routeId) ?? {
      turns: [] as string[],
      steps: (JSON.parse(row.steps) as Step[]).map(
        ({ mention, offset, providerId, model, device }) => ({
          mention,
          offset,
          providerId,
          model,
          computer: device?.mention,
        }),
      ),
    };
    routes.set(row.routeId, route);
    route.turns.push(row.sourceTurn);
    if (row.replyTurn) route.turns.push(row.replyTurn);
    return {
      taskId: row.taskId,
      worker: row.worker,
      title: row.title,
      peer: verified(row.peer, row.fingerprint),
      step: route.steps[row.position],
    };
  });
  return {
    parent: parent && from ? { id: parent.coordinator, peer: from } : undefined,
    tasks,
    routes: Array.from(routes.values()),
  };
}
