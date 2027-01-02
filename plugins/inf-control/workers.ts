import {
  type ExecutionPeer,
  type Input,
  integer,
  text,
} from "@inf.codes/plugin-sdk/server";
import {
  command,
  fail,
  freehand,
  models,
  preferred,
  providers,
  random,
  type State,
} from "./contract.ts";
import type { Stage } from "./routes.ts";

export type Progress = {
  status: string;
  result?: string;
};

export async function checkTarget(
  s: State,
  target: { providerId: string; model?: string },
  checkModel = true,
) {
  if (!s.policy.quota)
    fail("Agent messaging is off in Inf Control settings.", "messaging_off");
  if (
    target.providerId === freehand ||
    target.providerId === "inf.provider-notes" ||
    !(await providers(s.ctx)).some((p) => p.id === target.providerId)
  )
    fail(
      "The selected agent is unavailable on this computer.",
      "provider_unavailable",
    );
  if (
    target.model !== undefined &&
    (!target.model.trim() ||
      target.model.length > 192 ||
      /\p{Cc}/u.test(target.model) ||
      (checkModel &&
        !(await models(s, target.providerId)).some(
          (m) => m.id === target.model,
        )))
  )
    fail("Select a model in the composer.", "model_unavailable");
}

type Worker = {
  taskId: string;
  worker: string;
  token: string;
  revision: number;
  providerId: string;
  model: string | null;
  turnId: string | null;
  report: string | null;
  coordinator: string;
};

// Generated assignment text and reports are data, not skill selections.
export function quoteSkills(message: string) {
  return message.replace(/(^|\s)\$(?=[\w.-]+:)/g, "$1\\$");
}

// Only this plugin's authenticated peer handler accepts remote work. Requests
// never address an existing chat or choose a project, permission or tool.
export async function worker(s: State, input: Input, peer?: ExecutionPeer) {
  const { ctx, policy, session } = s;
  const action = text(input, "action");
  const owner = peer
    ? JSON.stringify([peer.deviceId, peer.fingerprint])
    : "local";
  if (action === "check" || action === "open") {
    const target = {
      providerId: text(input, "providerId"),
      model: input.model === undefined ? undefined : text(input, "model"),
    };
    // Validate the catalog during preparation. A live provider may itself be
    // the selected target, so dispatch must not re-enter that provider's RPC.
    await checkTarget(s, target, action === "check");
    if (action === "check") return { available: true };
    const taskId = text(input, "taskId");
    const title = text(input, "title");
    const coordinator = text(input, "coordinator");
    const expiresAt = Math.min(
      integer(input, "expiresAt"),
      Date.now() + 3600000,
    );
    if (
      !/^[\da-f]{32}$/.test(taskId) ||
      !/^[\da-f-]{36}$/.test(coordinator) ||
      [...title].length > 240 ||
      expiresAt <= Date.now()
    )
      fail("Invalid worker request");
    let workspaceId: string;
    if (peer) {
      // A local workspace path or ID has no authority on a different node.
      const project = await ctx.projects.scratch({ name: "Personal" });
      const space = await ctx.workspaces.attach({
        projectId: project.id,
        path: project.path,
      });
      workspaceId = space.id;
    } else
      workspaceId = (await ctx.chats.get({ chatId: coordinator })).workspaceId;
    const chat = await ctx.chats.create({
      workspaceId,
      parentChatId: peer ? undefined : coordinator,
      title,
      operationId: "mention/" + taskId,
    });
    await ctx.rpc.call({
      plugin: "inf.conversation",
      method: "setProvider",
      params: {
        chatId: chat.id,
        ...target,
        expectedRevision: 0,
      },
    });
    await ctx.db.run({
      sql: "INSERT INTO workers(taskId,token,owner,coordinator,worker,providerId,model,revision,session,epoch,expiresAt) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      params: [
        taskId,
        await random(ctx),
        owner,
        coordinator,
        chat.id,
        target.providerId,
        target.model ?? null,
        chat.revision,
        session,
        policy.epoch,
        expiresAt,
      ],
    });
    return chat;
  }
  const taskId = text(input, "taskId");
  // Revoking delegation must not prevent the original coordinator from
  // stopping its exact turn. Expired tasks cannot submit or read results.
  const run = await ctx.db.get<Worker>({
    sql: "SELECT * FROM workers WHERE owner=? AND taskId=? AND session=? AND (?='cancel' OR (epoch=? AND expiresAt>?))",
    params: [owner, taskId, session, action, policy.epoch, Date.now()],
  });
  if (!run) fail("No active assignment.", "task_closed");
  const chatId = run.worker;
  if (action === "submit") {
    if (run.turnId) return { id: run.turnId };
    const message = text(input, "message");
    command({ action: "start", title: "Assignment", message });
    const preference = await preferred(ctx, chatId);
    if (
      preference.providerId !== run.providerId ||
      (preference.model ?? null) !== run.model
    )
      fail("Worker settings changed.");
    const turn = await ctx.turns.queue({
      chatId,
      providerId: run.providerId,
      model: run.model ?? undefined,
      expectedChatRevision: run.revision,
      expectedLastTurnId: null,
      operationId: "mention/" + taskId,
      permission: "read-only",
      contextRef: { plugin: "inf.inf-control", id: run.token },
      text: quoteSkills(message),
    });
    await ctx.db.run({
      sql: "UPDATE workers SET turnId=? WHERE taskId=?",
      params: [turn.id, taskId],
    });
    return { id: turn.id };
  }
  if (!run.turnId) fail("Worker has not started.");
  if (action === "cancel") {
    const { status } = await ctx.turns.cancel({ turnId: run.turnId });
    return { status };
  }
  if (action !== "poll") fail("Unknown worker action.");
  const turn = await ctx.turns.get({ turnId: run.turnId });
  if (turn.chatId !== chatId || turn.providerId !== run.providerId)
    fail("Worker changed.");
  if (turn.status !== "completed") return { status: turn.status };
  if (run.report) return { status: turn.status, result: run.report };
  // Read only the assigned turn's final answer, never a later message,
  // attachments, history, internal activities or a worker's in-progress text.
  const page = await ctx.messages.page({ chatId, limit: 1 });
  const last = page.messages.at(-1);
  const result =
    last?.turnId === turn.id && last.role === "assistant" && last.text.trim();
  if (!result) return { status: "interrupted" };
  const chars = Array.from(result);
  return {
    status: turn.status,
    result: chars.length <= 4096 ? result : chars.slice(0, 4095).join("") + "…",
  };
}

export async function runOn<T>(
  s: State,
  stage: Stage,
  data: Input,
): Promise<T> {
  const params = { ...data, taskId: stage.taskId };
  if (!stage.peer) return (await worker(s, params)) as T;
  return s.ctx.peers.call<T>({
    deviceId: stage.peer,
    fingerprint: stage.fingerprint ?? fail("Missing computer."),
    params,
  });
}
