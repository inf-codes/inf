import {
  type Chat,
  definePlugin,
  type Input,
  integer,
  PluginError,
  type ToolRequest,
  text,
} from "@inf.codes/plugin-sdk/server";
import {
  type Call,
  command,
  fail,
  freehand,
  lookup,
  models,
  page,
  providers,
  random,
  readState,
  ref,
  resolveAgent,
  type State,
} from "./contract.ts";
import {
  chainFor,
  deliver,
  history,
  incoming,
  reconcile,
  replyTarget,
  stop,
} from "./mail.ts";
import {
  assignmentStatus,
  context,
  prepare,
  recordReport,
  relations,
  startStage,
} from "./routes.ts";
import { worker } from "./workers.ts";

async function overview(s: State) {
  const { ctx, policy, session } = s;
  const proposals = await ctx.db.all<{
    id: string;
    proof: string;
    proposal: string;
    expiresAt: number;
  }>({
    sql: "SELECT id,proof,proposal,expiresAt FROM requests WHERE state='review' AND session=? AND epoch=? AND expiresAt>? ORDER BY rowid DESC LIMIT 32",
    params: [session, policy.epoch, Date.now()],
  });
  const open = await ctx.db.get({
    sql: "SELECT id,chatId,sourceChatId FROM links WHERE session=? ORDER BY rowid DESC LIMIT 1",
    params: [session],
  });
  return {
    limit: policy.quota < 0 ? "unlimited" : policy.quota,
    autoArchive: !!policy.autoArchive,
    revision: policy.revision,
    deliveries: await history(s),
    proposals: proposals.map(({ proposal, ...other }) => ({
      ...JSON.parse(proposal).display,
      ...other,
    })),
    open: open ?? undefined,
  };
}
async function configure(s: State, input: Input) {
  const { ctx } = s;
  const revision = integer(input, "expectedRevision");
  const archive = input.autoArchive !== undefined;
  if (
    archive === (input.limit !== undefined) ||
    (archive
      ? typeof input.autoArchive !== "boolean"
      : ![0, 4, 8, 16, "unlimited"].includes(input.limit as string | number))
  )
    fail("Choose either a message limit or automatic archiving.");
  const quota = input.limit === "unlimited" ? -1 : (input.limit as number);
  const changed = await ctx.db.run(
    archive
      ? {
          sql: "UPDATE policy SET autoArchive=?,revision=revision+(autoArchive<>?) WHERE revision=?",
          params: [
            Number(input.autoArchive),
            Number(input.autoArchive),
            revision,
          ],
        }
      : {
          sql: "UPDATE policy SET quota=?,revision=revision+(quota<>?),epoch=epoch+(quota<>?) WHERE revision=?",
          params: [quota, quota, quota, revision],
        },
  );
  if (!changed.changes)
    fail("Settings changed. Refresh Inf Control.", "revision_conflict");
  return overview(await readState(ctx));
}
async function link(s: Call, chat: Chat) {
  await s.ctx.db.run({
    sql: "INSERT OR REPLACE INTO links VALUES(?,?,?,?)",
    params: [s.origin.chatId, chat.id, await random(s.ctx), s.session],
  });
}

async function execute(s: Call, approved?: string) {
  const { ctx, origin, args } = s;
  const { action, offset } = args;
  if (origin.tool?.contextRef) {
    if (action === "tasks") return assignmentStatus(s);
    if (origin.turn?.promptMode === "plan")
      fail("Leave plan mode to change chats.", "read_only");
    if (action === "reply") return recordReport(s);
    if (action !== "start")
      fail(
        "Only the selected assignment is available on this turn.",
        "not_assigned",
      );
    const previous = await incoming(s);
    const chain = await chainFor(s, previous);
    const { stage, target, agent } = await startStage(s, previous);
    if (!stage.peer) await link(s, target);
    return deliver(s, chain, target, agent, undefined, stage);
  }
  const source = await ctx.chats.get({ chatId: origin.chatId });
  const matches = (...parts: string[]) =>
    parts.some((value) =>
      value.toLowerCase().includes(args.query?.trim().toLowerCase() ?? ""),
    );
  if (action === "tasks") return history(s, s);
  if (action === "providers")
    return page(
      action,
      (await providers(ctx)).filter((p) => matches(p.id, p.name)),
      offset,
    );
  const projects = await ctx.projects.list();
  const spaces = await ctx.workspaces.list();
  const current =
    spaces.find((w) => w.id === source.workspaceId) ??
    fail("Source workspace unavailable");
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name;
  const selectProject = () =>
    args.project === "none"
      ? undefined
      : !args.project || args.project === "current"
        ? projects.find((p) => p.id === current.projectId)
        : lookup(s, "project", projects, args.project, (p) => p.name);
  const project = selectProject();
  const summary = (c: Chat) => {
    const projectId = spaces.find((w) => w.id === c.workspaceId)?.projectId;
    return {
      id: ref(s, "chat", c.id),
      title: c.title,
      pinned: c.pinned,
      archived: c.archived,
      project: projectId ? projectName(projectId) : undefined,
      projectId: projectId ? ref(s, "project", projectId) : undefined,
    };
  };
  if (action === "projects")
    return page(
      action,
      projects
        .map((p) => ({ id: ref(s, "project", p.id), name: p.name }))
        .filter((p) => matches(p.id, p.name)),
      offset,
    );
  if (action === "worktrees") {
    return page(
      action,
      spaces
        .filter((w) => w.projectId === project?.id)
        .map((w) => ({
          id: ref(s, "worktree", w.id),
          name: w.path.split(/[/\\]/).pop(),
          current: w.id === current.id,
        })),
      offset,
    );
  }
  if (action === "models") {
    const { providerId } = await resolveAgent(s, source, true);
    return page(
      action,
      (await models(s, providerId)).filter((m) => matches(m.id, m.name)),
      offset,
    );
  }
  const chats = await ctx.chats.list();
  const target = () =>
    !args.chat || args.chat === "current"
      ? source
      : lookup(s, "chat", chats, args.chat, (c) => c.title);
  if (action === "list") {
    const filtered = chats
      .filter(
        (c) => args.archived === undefined || c.archived === args.archived,
      )
      .filter((c) => {
        if (!args.project) return true;
        const w = spaces.find((w) => w.id === c.workspaceId);
        return project
          ? w?.projectId === project.id
          : !!w &&
              /[/\\]scratch$/.test(w.path) &&
              projectName(w.projectId) === "Personal";
      })
      .map(summary)
      .filter((c) => matches(c.id, c.title));
    return page("chats", filtered, offset);
  }
  if (action === "info") {
    const chat = target();
    const last = await ctx.turns.last({ chatId: chat.id });
    return {
      kind: "info",
      chat: {
        ...summary(chat),
        provider: last?.providerId,
        model: last?.model,
        status: last?.status ?? "empty",
      },
    };
  }
  if (origin.turn?.promptMode === "plan")
    fail("Leave plan mode to change chats.", "read_only");
  const parent = await incoming(s);
  if (parent && action !== "reply")
    fail("A delegated turn can only report on its assignment.", "not_assigned");
  if (action === "open") {
    const chat = target();
    await link(s, chat);
    return { status: "link_ready", chat: summary(chat) };
  }
  const create = action === "create" || action === "start";
  const replying =
    action === "reply" ? await replyTarget(s, parent) : undefined;
  const chat = create ? undefined : (replying?.chat ?? target());
  const isMail = !!args.message;
  if (isMail && s.policy.quota === 0)
    fail("Agent messaging is off in Inf Control settings.", "messaging_off");
  const agent = create
    ? await resolveAgent(s, source, true)
    : isMail && chat
      ? await resolveAgent(s, chat)
      : undefined;
  const fullAccess = isMail && agent?.providerId === freehand;
  if (
    agent &&
    args.model &&
    !approved &&
    !(await models(s, agent.providerId)).some((m) => m.id === args.model)
  )
    fail("Choose a model from models.", "model_unavailable");
  const slug = args.worktree?.startsWith("new:")
    ? args.worktree.slice(4)
    : undefined;
  if (args.worktree && !project) fail("Choose a Git project for the worktree");
  if (
    slug !== undefined &&
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug)
  )
    fail("Invalid worktree name");
  const workspace =
    args.worktree && !slug
      ? (spaces.find(
          (w) =>
            w.projectId === project?.id &&
            ref(s, "worktree", w.id) === args.worktree,
        ) ?? fail("Unknown worktree"))
      : project?.id === current.projectId
        ? current
        : spaces.find(
            (w) => w.projectId === project?.id && w.path === project?.path,
          );
  if (create && !slug && !workspace && args.project !== "none")
    fail("Attach the project's default worktree first");
  if (
    approved !== undefined ||
    fullAccess ||
    args.worktree ||
    (origin.tool?.fallback && !isMail) ||
    (action === "archive" && chat?.id === source.id)
  ) {
    const proposal = JSON.stringify({
      display: {
        action,
        chatId: source.id,
        targetChatId: chat?.id,
        title: chat?.title ?? args.title,
        newTitle: chat ? args.title : undefined,
        message: args.message,
        provider: agent?.providerId,
        model: args.model ?? agent?.model,
        fullAccess: fullAccess || undefined,
        workspacePath: args.worktree
          ? slug
            ? `${project?.path}-${slug}`
            : workspace?.path
          : undefined,
        branch: slug ? `inf/${slug}` : undefined,
      },
      revision: chat?.revision,
      previousTurn: fullAccess && chat ? agent?.previousTurn : undefined,
      sourceRevision: source.revision,
      workspaceId: workspace?.id,
      projectId: project?.id,
    });
    if (!approved) {
      const result = { status: "awaiting_confirmation", sent: false };
      await ctx.db.run({
        sql: "UPDATE requests SET state='review',proof=lower(hex(randomblob(24))),proposal=?,result=? WHERE id=? AND state='busy'",
        params: [proposal, JSON.stringify(result), origin.key],
      });
      return result;
    }
    if (approved !== proposal)
      fail("Target changed. Request a new review.", "stale_review");
  }
  const chainId = isMail
    ? await chainFor(s, parent, replying?.assignment)
    : undefined;
  if (create && agent) {
    let destination = workspace;
    if (slug)
      destination = await ctx.workspaces.create({
        projectId: project?.id ?? fail("Choose a project"),
        slug,
      });
    else if (args.project === "none") {
      const personal = await ctx.projects.scratch({ name: "Personal" });
      destination = await ctx.workspaces.attach({
        projectId: personal.id,
        path: personal.path,
      });
    }
    if (!destination) fail("No workspace");
    const next = await ctx.chats.create({
      workspaceId: destination.id,
      parentChatId:
        action === "start" && source.workspaceId === destination.id
          ? source.id
          : undefined,
      title: text(args, "title").trim(),
      operationId: origin.key,
    });
    const model = args.model ?? agent.model;
    if (agent.providerId === freehand) {
      if (!chainId)
        await ctx.values.set({
          scope: "chat",
          id: next.id,
          key: "recipient",
          value: model ? { providerId: freehand, model } : freehand,
          expectedRevision: 0,
        });
    } else
      await ctx.rpc.call({
        plugin: "inf.conversation",
        method: "setProvider",
        params: {
          chatId: next.id,
          providerId: agent.providerId,
          model,
          expectedRevision: 0,
        },
      });
    await link(s, next);
    if (chainId)
      return deliver(s, chainId, next, {
        providerId: agent.providerId,
        model,
        previousTurn: null,
      });
    return { status: "created", chat: summary(next) };
  }
  if (!chat) fail("Choose a chat");
  if (chainId && agent)
    return deliver(s, chainId, chat, agent, replying?.assignment);
  const edit = { chatId: chat.id, expectedRevision: chat.revision };
  if (action === "rename")
    await ctx.chats.rename({ ...edit, title: text(args, "title").trim() });
  else if (action === "archive" || action === "restore")
    await ctx.chats.update({ ...edit, archived: action === "archive" });
  else if (action === "pin" || action === "unpin")
    await ctx.chats.update({ ...edit, pinned: action === "pin" });
  else fail("Unsupported Inf Control action");
  return {
    status: "updated",
    chat: summary(await ctx.chats.get({ chatId: chat.id })),
  };
}

async function finish(s: Call, approved?: string) {
  try {
    const result = await execute(s, approved);
    if (!("status" in result && result.status === "awaiting_confirmation")) {
      await s.ctx.db.run({
        sql: "UPDATE requests SET state='done',result=?,proof=NULL WHERE id=?",
        params: [JSON.stringify(result), s.origin.key],
      });
    }
    return result;
  } catch (error) {
    await s.ctx.db.run({
      sql: "UPDATE requests SET state='failed',proof=NULL WHERE id=? AND state='busy'",
      params: [s.origin.key],
    });
    throw error;
  }
}

async function submit(s: State, input: Input, tool?: ToolRequest) {
  const { ctx, policy, session } = s;
  const args = command(tool?.arguments ?? input.arguments);
  const chatId = tool?.chatId ?? text(input, "chatId");
  const turn = tool ? await ctx.turns.get({ turnId: tool.turnId }) : undefined;
  const key = tool
    ? JSON.stringify([tool.turnId, tool.callId])
    : input.operationId
      ? JSON.stringify(["client", chatId, text(input, "operationId")])
      : await random(ctx);
  const call = { ...s, args, origin: { key, turn, chatId, tool } };
  if (
    [
      "list",
      "info",
      "models",
      "providers",
      "tasks",
      "projects",
      "worktrees",
    ].includes(args.action)
  )
    return execute(call);
  const payload = JSON.stringify({
    chatId,
    args,
    tool: tool ? { ...tool, models: undefined } : undefined,
  });
  const receipt = await ctx.db.run({
    sql: "INSERT INTO requests(id,payload,state,session,epoch,expiresAt) VALUES(?,?,'busy',?,?,?) ON CONFLICT(id) DO NOTHING",
    params: [key, payload, session, policy.epoch, Date.now() + 600000],
  });
  if (!receipt.changes) {
    const prior = await ctx.db.get<{ payload: string; result: string | null }>({
      sql: "SELECT payload,result FROM requests WHERE id=?",
      params: [key],
    });
    if (prior?.payload !== payload || !prior.result)
      fail(
        "Request already submitted. Check tasks before retrying.",
        "operation_conflict",
      );
    return JSON.parse(prior.result);
  }
  return finish(call);
}

async function decide(s: State, input: Input) {
  const key = text(input, "id");
  const proof = text(input, "proof");
  if (typeof input.approve !== "boolean") fail("Choose approve or decline");
  const { ctx, policy, session } = s;
  const approved = await ctx.db.run({
    sql: "UPDATE requests SET state=?,proof=NULL,result=? WHERE id=? AND proof=? AND state='review' AND session=? AND epoch=? AND expiresAt>?",
    params: [
      input.approve ? "busy" : "declined",
      input.approve ? null : JSON.stringify({ status: "declined" }),
      key,
      proof,
      session,
      policy.epoch,
      Date.now(),
    ],
  });
  if (!approved.changes)
    fail("Review expired or already resolved.", "stale_review");
  if (!input.approve) return { status: "declined" };
  const data = await ctx.db.get<{ payload: string; proposal: string }>({
    sql: "SELECT payload,proposal FROM requests WHERE id=?",
    params: [key],
  });
  if (!data) fail("Review unavailable");
  const { chatId, tool, args } = JSON.parse(data.payload);
  const turn = tool ? await ctx.turns.get({ turnId: tool.turnId }) : undefined;
  if (turn && turn.status !== "completed" && turn.status !== "running")
    fail("Original turn ended unsuccessfully.", "stale_review");
  return finish(
    { ...s, origin: { key, chatId, turn, tool }, args },
    data.proposal,
  );
}

export default definePlugin((ctx) => {
  ctx.rpc.handle("computers", () => ctx.peers.list());
  ctx.rpc.handle("relations", async (input) =>
    relations(await readState(ctx), input),
  );
  ctx.rpc.handle("prepare", async (input) =>
    prepare(await readState(ctx), input),
  );
  ctx.rpc.handle("context", async (input) =>
    context(await readState(ctx), input),
  );
  ctx.peers.register(async ({ peer, params }) =>
    worker(await readState(ctx), params, peer),
  );
  ctx.tools.register(async (tool) => {
    try {
      return await submit(await readState(ctx), {}, tool);
    } catch (e) {
      // No OS error, binary output, path or private plugin data may cross into model context.
      if (
        e instanceof PluginError &&
        [
          "invalid_params",
          "not_assigned",
          "ambiguous_target",
          "task_limit",
          "task_closed",
          "messaging_off",
          "read_only",
          "model_unavailable",
          "provider_unavailable",
        ].includes(e.code)
      )
        throw e;
      fail(
        "The action could not be completed. Check the target and task status in Inf.",
        "control_error",
      );
    }
  });
  ctx.rpc.handle("overview", async () => overview(await readState(ctx)));
  ctx.rpc.handle("request", async (input) =>
    submit(await readState(ctx), input),
  );
  ctx.rpc.handle("configure", async (input) =>
    configure(await readState(ctx), input),
  );
  ctx.rpc.handle("decide", async (input) =>
    decide(await readState(ctx), input),
  );
  ctx.rpc.handle("stop", async (input) =>
    stop(await readState(ctx), text(input, "taskId")),
  );
  ctx.jobs.register("reconcile", async () => reconcile(await readState(ctx)));
});
