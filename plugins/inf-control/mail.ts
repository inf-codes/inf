import {
  type Chat,
  PluginError,
  type Turn,
  text,
} from "@inf.codes/plugin-sdk/server";
import {
  type Call,
  fail,
  freehand,
  page,
  preferred,
  random,
  ref,
  type State,
} from "./contract.ts";
import { contextRef, type Stage, stageFor } from "./routes.ts";
import { type Progress, quoteSkills, runOn } from "./workers.ts";

type Assignment = {
  taskId: string;
  chainId: string;
  coordinator: string;
  worker: string;
  archiveRevision: number | null;
  chatRevision: number;
};
type Delivery = {
  seq: number;
  taskId: string;
  chainId: string;
  sender: string;
  recipient: string;
  text: string;
  providerId: string;
  model: string | null;
  expectedRevision: number;
  previousTurn: string | null;
  turnId: string | null;
  sourceTurn: string | null;
  status: string;
  assignment: number;
  final: number;
  createdAt: number;
};
const active = "('pending','starting','admitted')";
const running = (turn: Turn | null) =>
  turn?.status === "queued" ||
  turn?.status === "running" ||
  turn?.status === "waiting_for_input";
const unavailable = () =>
  fail(
    "This assignment has expired or was stopped. Check tasks.",
    "task_closed",
  );

export async function incoming({ ctx, origin }: Call) {
  if (!origin.turn) return null;
  return ctx.db.get<Delivery>({
    sql: "SELECT * FROM deliveries WHERE turnId=? AND recipient=?",
    params: [origin.turn.id, origin.chatId],
  });
}

export async function replyTarget(s: Call, source: Delivery | null) {
  const { ctx, args, origin } = s;
  const taskId = args.task ?? source?.taskId;
  if (!taskId) fail("Specify the task ID for this reply");
  const row = await ctx.db.get<Assignment>({
    sql: "SELECT * FROM assignments WHERE taskId=? AND (worker=? OR coordinator=?)",
    params: [taskId, origin.chatId, origin.chatId],
  });
  if (!row) fail("This chat is not a participant", "not_assigned");
  if (await stageFor(s, taskId))
    fail("This assignment returns its result automatically.", "not_assigned");
  const worker = row.worker === origin.chatId;
  if (origin.tool && (worker || source) && source?.taskId !== row.taskId)
    fail("Reply on the turn assigned to this task.", "not_assigned");
  if (args.final && (!worker || !source || source.sender !== row.coordinator))
    fail(
      "Only the assigned worker turn can submit a final report.",
      "not_assigned",
    );
  return {
    chat: await ctx.chats.get({
      chatId: worker ? row.coordinator : row.worker,
    }),
    assignment: row,
  };
}

export async function chainFor(
  s: Call,
  source: Delivery | null,
  task?: Assignment,
) {
  const { ctx, policy, session, origin } = s;
  if (policy.quota === 0)
    fail("Agent messaging is off in Inf Control settings.", "messaging_off");
  let id = task?.chainId ?? source?.chainId;
  if (!id) {
    const key = origin.turn?.id ?? origin.key;
    await ctx.db.run({
      sql: "INSERT INTO chains(id,origin,expiresAt,quota,epoch,session) VALUES(?,?,?,?,?,?) ON CONFLICT(origin) DO NOTHING",
      params: [
        await random(ctx),
        key,
        Date.now() + 3600000,
        policy.quota,
        policy.epoch,
        session,
      ],
    });
    id = (
      await ctx.db.get<{ id: string }>({
        sql: "SELECT id FROM chains WHERE origin=?",
        params: [key],
      })
    )?.id;
  }
  if (!id) return unavailable();
  const chain = await ctx.db.get<{ quota: number; used: number }>({
    sql: "SELECT quota,(SELECT count(*) FROM deliveries WHERE chainId=c.id) AS used FROM chains c WHERE id=? AND stopped=0 AND session=? AND epoch=? AND expiresAt>?",
    params: [id, session, policy.epoch, Date.now()],
  });
  if (!chain) return unavailable();
  if (chain.quota >= 0 && chain.used >= chain.quota)
    fail("Message limit reached for this chain.", "task_limit");
  return id;
}

async function wake(s: State) {
  // Share one job across all pending deliveries. No timer runs when idle.
  const dueAt = (Math.floor(Date.now() / 1500) + 1) * 1500;
  await s.ctx.jobs.enqueue({
    job: "reconcile",
    operationId: `reconcile/${dueAt}`,
    dueAt,
  });
}

export async function deliver(
  s: State & {
    args: Call["args"];
    origin: {
      chatId: string;
      turn?: Pick<Turn, "id">;
      tool?: Call["origin"]["tool"];
    };
  },
  chainId: string,
  target: Chat,
  agent: { providerId: string; model?: string; previousTurn: string | null },
  task?: Assignment,
  stage?: Stage,
) {
  const { ctx, origin, policy, args } = s;
  if (target.id === origin.chatId || target.archived)
    fail("Choose a different, unarchived chat");
  const taskId = task?.taskId ?? stage?.taskId ?? (await random(ctx));
  const now = Date.now();
  if (!task) {
    await ctx.db.run({
      sql: "INSERT INTO assignments VALUES(?,?,?,?,?,?)",
      params: [
        taskId,
        chainId,
        origin.chatId,
        target.id,
        args.action === "start" && policy.autoArchive && !stage?.peer
          ? policy.revision
          : null,
        target.revision,
      ],
    });
  }
  // Admission and quota checks are one SQLite write, even across simultaneous workers.
  const receipt = await ctx.db.run({
    sql: `INSERT INTO deliveries(taskId,chainId,sender,recipient,text,providerId,model,expectedRevision,previousTurn,sourceTurn,status,assignment,final,createdAt)
 SELECT ?,c.id,?,?,?,?,?,?,?,?,'pending',?,?,? FROM chains c,policy p
 WHERE c.id=? AND c.stopped=0 AND c.session=? AND c.expiresAt>? AND c.epoch=p.epoch
 AND (c.quota<0 OR (SELECT count(*) FROM deliveries WHERE chainId=c.id)<c.quota)
 AND (SELECT count(*) FROM deliveries WHERE status IN ${active})<64
 AND (SELECT count(*) FROM deliveries WHERE recipient=? AND status IN ${active})<12`,
    params: [
      taskId,
      origin.chatId,
      target.id,
      text(args, "message"),
      agent.providerId,
      agent.model ?? null,
      target.revision,
      agent.previousTurn,
      origin.turn?.id ?? null,
      task ? 0 : 1,
      args.final ? 1 : 0,
      now,
      chainId,
      s.session,
      now,
      target.id,
    ],
  });
  if (!receipt.changes)
    fail(
      "Cannot add a delivery. Check the message limit, queue and assignment.",
      "task_limit",
    );
  await wake(s);
  const row = await ctx.db.get<Delivery>({
    sql: "SELECT * FROM deliveries WHERE seq=?",
    params: [receipt.lastInsertRowid],
  });
  if (!row) return unavailable();
  const status = await admit(s, row);
  if (status === "failed")
    fail(
      "The recipient changed or the provider rejected this task.",
      "delivery_failed",
    );
  return {
    status,
    taskId,
    chatId: stage?.peer
      ? undefined
      : origin.tool
        ? ref(s, "chat", target.id)
        : target.id,
    ...(stage && !task && { automaticReport: true }),
  };
}

async function update(
  s: State,
  row: Delivery,
  status: string,
  turnId?: string,
) {
  const changed = await s.ctx.db.run({
    sql: "UPDATE deliveries SET status=?,turnId=coalesce(?,turnId) WHERE seq=? AND status=?",
    params: [status, turnId ?? null, row.seq, row.status],
  });
  return changed.changes > 0;
}

async function claim(s: State, row: Delivery) {
  const changed = await s.ctx.db.run({
    sql: `UPDATE deliveries SET status='starting' WHERE seq=? AND status='pending'
      AND EXISTS(SELECT 1 FROM chains c,policy p WHERE c.id=deliveries.chainId AND c.epoch=p.epoch AND c.session=? AND c.stopped=0 AND c.expiresAt>?)`,
    params: [row.seq, s.session, Date.now()],
  });
  if (changed.changes) row.status = "starting";
  return !!changed.changes;
}

async function admit(s: State, row: Delivery) {
  const { ctx } = s;
  try {
    const stage = await stageFor(s, row.taskId);
    if (stage && row.assignment) {
      if (!(await claim(s, row))) return "pending";
      const turn = await runOn<{ id: string }>(s, stage, {
        action: "submit",
        message: row.text,
      });
      if (!(await update(s, row, "admitted", turn.id)))
        await runOn(s, stage, { action: "cancel" });
      return "admitted";
    }
    const predecessor = await ctx.db.get<{
      status: string;
      turnId: string | null;
    }>({
      sql: "SELECT status,turnId FROM deliveries WHERE recipient=? AND seq<? AND previousTurn IS ? AND status NOT IN ('failed','stopped','cancelled','interrupted') ORDER BY seq DESC LIMIT 1",
      params: [row.recipient, row.seq, row.previousTurn],
    });
    if (predecessor && !predecessor.turnId) return "pending";
    const target = await ctx.chats.get({ chatId: row.recipient });
    const last = await ctx.turns.last({ chatId: row.recipient });
    const configured = await preferred(ctx, row.recipient);
    if (
      target.revision !== row.expectedRevision ||
      target.archived ||
      (configured.revision > 0 && configured.providerId !== row.providerId) ||
      (last?.id ?? null) !== (predecessor?.turnId ?? row.previousTurn)
    ) {
      await update(s, row, "failed");
      return "failed";
    }
    if (running(last)) return "pending";
    if (!(await claim(s, row))) return "pending";
    const turn = await ctx.turns.start({
      chatId: row.recipient,
      expectedLastTurnId: last?.id ?? null,
      expectedChatRevision: row.expectedRevision,
      providerId: row.providerId,
      model: row.model ?? undefined,
      permission: row.providerId === freehand ? "full" : "read-only",
      operationId: `control/${row.taskId}/${row.seq}`,
      ...(stage && { contextRef: contextRef(stage.reportKey) }),
      text: `[Inf Control · ${row.assignment ? "assignment" : "message"} · task ${row.taskId} · from ${ref(s, "chat", row.sender)}]\n${row.providerId === freehand ? "$inf.inf-control:delegate\n" : ""}${stage ? quoteSkills(row.text) : row.text}`,
    });
    if (!(await update(s, row, "admitted", turn.id)))
      await ctx.turns.cancel({ turnId: turn.id });
    return "admitted";
  } catch (error) {
    if (error instanceof PluginError && error.code === "chat_busy") {
      await update(s, row, "pending");
      return "pending";
    }
    await update(s, row, "failed");
    return "failed";
  }
}

async function cancel(s: State, row: Delivery) {
  const stage = row.assignment && (await stageFor(s, row.taskId));
  if (stage) return runOn<Progress>(s, stage, { action: "cancel" });
  if (row.turnId) return s.ctx.turns.cancel({ turnId: row.turnId });
}

export async function stop(s: State, taskId: string) {
  const { ctx } = s;
  const task = await ctx.db.get<Assignment>({
    sql: "SELECT * FROM assignments WHERE taskId=?",
    params: [taskId],
  });
  if (!task) fail("Unknown assignment", "not_found");
  await ctx.db.run({
    sql: "UPDATE chains SET stopped=1 WHERE id=?",
    params: [task.chainId],
  });
  const rows = await ctx.db.all<Delivery>({
    sql: `SELECT * FROM deliveries WHERE chainId=? AND status IN ${active}`,
    params: [task.chainId],
  });
  for (const row of rows) {
    const turn = await cancel(s, row).catch(() => null);
    await update(
      s,
      row,
      turn?.status === "completed" ? "completed" : "stopped",
    );
  }
  return { status: "stopped", chainId: task.chainId };
}

async function archive(s: State) {
  const { ctx, policy } = s;
  if (!policy.autoArchive) return;
  const candidates = await ctx.db.all<
    Assignment & { sourceTurn: string; turnId: string; seq: number }
  >({
    sql: `SELECT a.*,d.sourceTurn,d.turnId,d.seq FROM assignments a
 JOIN deliveries d ON d.seq=(SELECT max(seq) FROM deliveries WHERE taskId=a.taskId)
 JOIN chains c ON a.chainId=c.id
 WHERE a.archiveRevision=? AND c.session=? AND c.epoch=? AND c.stopped=0 AND d.final=1 AND d.status='completed'
 AND NOT EXISTS(SELECT 1 FROM deliveries WHERE chainId=c.id AND status IN ${active}) LIMIT 32`,
    params: [policy.revision, s.session, policy.epoch],
  });
  for (const task of candidates) {
    const last = await ctx.turns.last({ chatId: task.worker });
    const report = await ctx.turns
      .get({ turnId: task.turnId })
      .catch(() => null);
    if (running(last) || running(report)) continue;
    const guarded = await ctx.db.run({
      sql: "UPDATE assignments SET archiveRevision=NULL WHERE taskId=? AND archiveRevision=(SELECT revision FROM policy WHERE autoArchive=1) AND (SELECT max(seq) FROM deliveries WHERE taskId=?)=? AND (SELECT stopped FROM chains WHERE id=chainId)=0",
      params: [task.taskId, task.taskId, task.seq],
    });
    if (
      !guarded.changes ||
      last?.id !== task.sourceTurn ||
      last.status !== "completed" ||
      report?.status !== "completed"
    )
      continue;
    if ((await ctx.turns.queued({ chatId: task.worker })).length) continue;
    await ctx.chats
      .update({
        chatId: task.worker,
        archived: true,
        expectedRevision: task.chatRevision,
        expectedLastTurnId: task.sourceTurn,
      })
      .catch(() => undefined);
  }
}

// A worker may finish before the coordinator's tool call has returned. Only
// resume the exact parent turn, never interrupt a newer user request.
async function collect(s: State, row: Delivery, stage: Stage) {
  const { ctx } = s;
  const parent = await ctx.turns.last({ chatId: row.sender });
  // A newer question can check on the running assignment. Wait until it
  // finishes so an arriving report cannot race its answer or start twice.
  if (running(parent)) return;
  if (
    parent?.status !== "completed" ||
    (parent.id !== stage.sourceTurn &&
      !(await ctx.db.get({
        sql: "SELECT 1 FROM status_checks WHERE taskId=? AND turnId=?",
        params: [stage.taskId, parent.id],
      })))
  ) {
    await cancel(s, row).catch(() => null);
    await update(s, row, "stopped");
    return;
  }
  const progress = await runOn<Progress>(s, stage, { action: "poll" }).catch(
    (e: unknown) => {
      if (
        e instanceof PluginError &&
        [
          "peer_offline",
          "transport_busy",
          "transport_io",
          "remote_response_failed",
          "offline",
          "timeout",
          "outcome_unknown",
          "unavailable",
        ].includes(e.code)
      )
        return null;
      return { status: "interrupted", result: undefined };
    },
  );
  if (
    !progress ||
    ["queued", "running", "waiting_for_input"].includes(progress.status)
  )
    return;
  const target = await ctx.chats.get({ chatId: row.sender });
  const task = await ctx.db.get<Assignment>({
    sql: "SELECT * FROM assignments WHERE taskId=?",
    params: [row.taskId],
  });
  if (!task || !row.turnId || target.archived) {
    await update(s, row, "stopped");
    return;
  }
  const result = progress.status === "completed" && progress.result;
  const status = result
    ? "completed"
    : progress.status === "cancelled"
      ? "cancelled"
      : "failed";
  if (!(await update(s, row, status))) return;
  await deliver(
    {
      ...s,
      origin: { chatId: row.recipient, turn: { id: row.turnId } },
      args: {
        action: "reply",
        message:
          result ||
          "The selected agent did not return a result. The assignment has stopped.",
        final: !!result,
      },
    },
    row.chainId,
    target,
    {
      providerId: parent.providerId,
      model: parent.model ?? undefined,
      previousTurn: parent.id,
    },
    task,
    stage,
  );
}

export async function reconcile(s: State) {
  const { ctx, session, policy } = s;
  const deliveries = await ctx.db.all<
    Delivery & {
      session: string;
      epoch: number;
      expiresAt: number;
      stopped: number;
    }
  >({
    sql: `SELECT d.*,c.session,c.epoch,c.expiresAt,c.stopped FROM deliveries d JOIN chains c ON c.id=d.chainId WHERE d.status IN ${active} ORDER BY d.seq LIMIT 64`,
  });
  for (const row of deliveries) {
    if (row.session !== session) {
      await update(s, row, "interrupted");
      continue;
    }
    if (row.status === "admitted" && row.turnId) {
      const stage = row.assignment && (await stageFor(s, row.taskId));
      if (stage) {
        if (
          row.stopped ||
          row.epoch !== policy.epoch ||
          row.expiresAt <= Date.now()
        ) {
          await cancel(s, row).catch(() => null);
          await update(s, row, "stopped");
        } else
          await collect(s, row, stage).catch(() => update(s, row, "failed"));
        continue;
      }
      const turn = await ctx.turns
        .get({ turnId: row.turnId })
        .catch(() => null);
      if (!running(turn)) await update(s, row, turn?.status ?? "interrupted");
    } else if (
      row.stopped ||
      row.epoch !== policy.epoch ||
      row.expiresAt <= Date.now()
    )
      await update(s, row, "stopped");
    else if (row.status === "pending") await admit(s, row);
    else if (row.createdAt < Date.now() - 60000)
      await update(s, row, "interrupted");
  }
  await archive(s);
  if (
    await ctx.db.get({
      sql: `SELECT 1 FROM deliveries WHERE status IN ${active} LIMIT 1`,
    })
  )
    await wake(s);
  return { checked: deliveries.length };
}

export async function history(s: State, call?: Call) {
  const offset = call?.args.offset ?? 0;
  const chatId = call?.origin.chatId;
  const rows = await s.ctx.db.all<
    Delivery & {
      coordinator: string;
      worker: string;
      workerTitle: string | null;
      workerPeer: string | null;
      quota: number;
      used: number;
      expiresAt: number;
      stopped: number;
      session: string;
    }
  >({
    sql: `SELECT d.*, a.coordinator,a.worker,t.title AS workerTitle,t.peer AS workerPeer,c.quota, c.expiresAt,c.stopped,c.session,(SELECT count(*) FROM deliveries WHERE chainId=c.id) AS used
 FROM deliveries d JOIN chains c ON c.id=d.chainId JOIN assignments a ON a.taskId=d.taskId LEFT JOIN stages t ON t.taskId=d.taskId ${chatId ? "WHERE sender=? OR recipient=?" : ""} ORDER BY d.seq DESC LIMIT ? OFFSET ?`,
    params: [...(chatId ? [chatId, chatId] : []), call ? 13 : 64, offset],
  });
  const items = rows.map((row) => ({
    ...(call
      ? {}
      : {
          coordinator: row.coordinator,
          worker: row.worker,
          workerPeer: row.workerPeer ?? undefined,
          workerTitle: row.workerTitle ?? undefined,
        }),
    seq: row.seq,
    taskId: row.taskId,
    chainId: row.chainId,
    from: call
      ? row.workerPeer && !row.assignment
        ? "remote worker"
        : ref(s, "chat", row.sender)
      : row.sender,
    to: call
      ? row.workerPeer && row.assignment
        ? "remote worker"
        : ref(s, "chat", row.recipient)
      : row.recipient,
    text: row.text,
    status:
      row.session !== s.session &&
      ["pending", "starting", "admitted"].includes(row.status)
        ? "interrupted"
        : row.status === "starting"
          ? "pending"
          : row.status,
    assignment: !!row.assignment,
    final: !!row.final,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    used: row.used,
    limit: row.quota < 0 ? "unlimited" : row.quota,
    stopped: !!row.stopped,
    provider: row.providerId,
    model: row.model ?? undefined,
  }));
  if (!call) return items;
  return {
    ...page("tasks", items, 0, 12),
    nextOffset: items.length > 12 ? offset + 12 : null,
  };
}
