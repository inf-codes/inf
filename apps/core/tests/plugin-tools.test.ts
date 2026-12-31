import { expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { buildPlugin } from "../../../packages/plugin-sdk/build";
import { catalog, newProfile, start } from "./harness";

const tool = "fixture.control";
const providerId = "fixture.provider";
const denied = { code: "permission_denied" };
const inputSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: ["inspect", "delegate"] },
    target: { type: "string", maxLength: 64 },
    offset: { type: "integer", minimum: 0 },
  },
  required: ["action"],
};

async function build(
  manifest: { id: string } & Record<string, unknown>,
  body: string,
) {
  const dir = newProfile();
  await Bun.write(
    join(dir, "plugin.json"),
    JSON.stringify({
      version: "1.0.0",
      entries: { server: "server.ts" },
      ...manifest,
    }),
  );
  await Bun.write(
    join(dir, "server.ts"),
    `import {definePlugin} from "@inf.codes/plugin-sdk/server";
     async function error(fn) {
       try { await fn(); return "unexpected success"; }
       catch (e) { return e.code; }
     }
     export default definePlugin(ctx => { ${body} });`,
  );
  await buildPlugin(dir);
  return {
    manifest: await Bun.file(join(dir, "dist/plugin.json")).json(),
    source: await Bun.file(join(dir, "dist/server.js")).text(),
  };
}

async function fixture() {
  const file = join(newProfile(), "test.json");
  const entries = (await Bun.file(catalog).json()).filter(
    ({ manifest }: { manifest: { id: string } }) =>
      ["inf.projects", "inf.conversation"].includes(manifest.id),
  );
  entries.push(
    await build(
      {
        id: tool,
        optional: true,
        methods: [
          "tool.run",
          "decide",
          "session",
          "worktree",
          "worker.reconcile",
        ],
        permissions: [
          "projects.read",
          "workspaces.read",
          "workspaces.create",
          "turns.write",
          "turns.read",
          "providers.read",
          "jobs.run",
          "rpc:fixture.provider/provider.run",
        ],
        jobs: { reconcile: {} },
        tool: {
          name: "fixture",
          description: "Test dispatch",
          instructions: "Inspect only.",
          inputSchema,
        },
      },
      `
    ctx.rpc.handle("session", () => ctx.runtime.sessionId());
    ctx.rpc.handle("decide", async ({session}) => session === await ctx.runtime.sessionId());
    ctx.rpc.handle("worktree", p => ctx.workspaces.create(p));
    ctx.jobs.register("reconcile", async ({params}) => {
      if (params.chatId) return ctx.turns.start(params);
      return {
        tools: await error(() => ctx.turn.tools()),
        provider: await error(() => ctx.rpc.call({plugin:"fixture.provider",method:"provider.run",params:{}})),
      };
    });
    ctx.tools.register(async request => {
      const current = await ctx.turns.last({chatId: request.chatId});
      const result = {
        request, current: current.id,
        projects: await ctx.projects.list(),
        workspaces: await ctx.workspaces.list(),
        providers: await ctx.providers.list(),
      };
      if(request.arguments.action === "delegate") {
        const input = { providerId: request.providerId, text:"child", operationId:request.turnId };
        result.child = await ctx.turns.start({...input,chatId:request.arguments.target});
        result.queued = await ctx.turns.queue({...input,chatId:request.chatId,operationId:request.turnId+"-queue"});
      }
      return result;
    });
  `,
    ),
  );
  entries.push(
    await build(
      {
        id: providerId,
        provider: { id: providerId, name: "Fixture" },
        methods: ["provider.run", "provider.respond", "probe", "worker.job"],
        permissions: [
          "provider.run",
          "jobs.run",
          "rpc:fixture.control/decide",
          "rpc:fixture.control/tool.run",
          "rpc:inf.conversation/queue",
        ],
        jobs: { job: {} },
      },
      `
    const probe = async () => ({
      discover: await error(() => ctx.turn.tools()),
      invoke: await error(() => ctx.turn.callTool({})),
      decision: await error(() => ctx.rpc.call({plugin:"fixture.control",method:"decide",params:{}})),
      private: await error(() => ctx.rpc.call({plugin:"fixture.control",method:"tool.run",params:{}})),
      worktree: await error(() => ctx.workspaces.create({})),
    });
    ctx.rpc.handle("probe", probe);
    ctx.jobs.register("job", ({params}) => params.chatId
      ? ctx.rpc.call({plugin:"inf.conversation",method:"queue",params})
      : probe());
    async function run(p) {
      const tools = await ctx.turn.tools();
      const data = {count:tools.length,marker:tools[0]?.marker};
      const call = {name:"fixture",callId:"a",arguments:{action:"inspect"},models:[{id:"fast",name:"Fast"}]};
      if (p.text === "ask" && !p.answer) return {status:"waiting_for_input",question:"Continue?"};
      if (p.text === "invalid") {
        data.errors = [];
        for (const patch of [
          {chatId:"forged"}, {turnId:"forged"}, {providerId:"other"}, {arguments:[]},
          {arguments:{action:"unknown"}}, {arguments:{action:"inspect",offset:-1}},
          {arguments:{action:"inspect",target:"x".repeat(65)}}, {models:[{id:"a",name:""}]},
        ]) data.errors.push(await error(() => ctx.turn.callTool({...call,...patch})));
        data.first = await ctx.turn.callTool({...call,fallback:true});
        data.duplicate = await error(() => ctx.turn.callTool(call));
        data.second = await error(() => ctx.turn.callTool({...call,callId:"b",fallback:true}));
      } else if (p.text === "disabled") {
        data.error = await error(() => ctx.turn.callTool(call));
      } else if (p.text !== "child") {
        if(p.text !== "ask") call.arguments={action:"delegate",target:p.text};
        data.result = await ctx.turn.callTool(call);
      }
      await ctx.turn.delta({text:JSON.stringify(data)});
      return {status:"completed"};
    }
    ctx.providers.register({run, respond:run});
  `,
    ),
  );
  await Bun.write(file, JSON.stringify(entries));
  return file;
}

const file = await fixture();
type Instance = ReturnType<typeof start>;
async function answer(core: Instance, id: string) {
  await core.waitFor(id, "completed");
  const state = await core.call("state.snapshot");
  return JSON.parse(
    state.messages.find(
      (m: { turnId: string; role: string }) =>
        m.turnId === id && m.role === "assistant",
    ).text,
  );
}

test("only running providers dispatch tools with a host-bound origin, including resume and queue", async () => {
  const core = start(newProfile(), file);
  try {
    const { chat, project, workspace } = await core.open();
    const target = await core.open("Worker");
    const send = (text: string) =>
      core.conversation("send", {
        chatId: chat.id,
        providerId,
        text,
        operationId: text,
      });
    const { id } = await send(target.chat.id);
    const { result, marker } = await answer(core, id);
    expect(result).toMatchObject({
      request: {
        turnId: id,
        chatId: chat.id,
        providerId,
        fallback: false,
        models: [{ id: "fast", name: "Fast" }],
      },
      current: id,
      projects: [project],
      workspaces: [workspace],
      providers: [{ id: providerId, enabled: true, configured: true }],
      child: { chatId: target.chat.id },
      queued: { status: "queued" },
    });
    expect(marker).toMatch(/^[a-f0-9-]{36}$/);
    for (const child of [result.child, result.queued]) {
      const info = await answer(core, child.id);
      expect(info.count).toBe(1);
      expect(info.marker).not.toBe(marker);
    }
    const waiting = await send("ask");
    const { interactionId } = await core.waitFor(
      waiting.id,
      "waiting_for_input",
    );
    await core.call("turns.respond", {
      turnId: waiting.id,
      interactionId,
      answer: "yes",
    });
    expect((await answer(core, waiting.id)).result.current).toBe(waiting.id);
    const invalid = await answer(core, (await send("invalid")).id);
    expect(invalid.errors).toEqual(Array(8).fill("invalid_params"));
    expect(invalid.first.request.fallback).toBe(true);
    expect(invalid.duplicate).toBe("duplicate_tool_call");
    expect(invalid.second).toBe("duplicate_tool_call");
    await core.call("plugins.enable", { id: tool, enabled: false });
    expect(await answer(core, (await send("disabled")).id)).toEqual({
      count: 0,
      error: "plugin_disabled",
    });
  } finally {
    await core.stop();
  }
});

test("no tool authority in public RPC, nested calls or workers, and decisions expire on disable and restart", async () => {
  const profile = newProfile();
  let core = start(profile, file);
  try {
    const deniedCalls = {
      discover: "permission_denied",
      invoke: "permission_denied",
      decision: "permission_denied",
      private: "permission_denied",
      worktree: "permission_denied",
    };
    await expect(core.plugin(tool, "tool.run", {})).rejects.toMatchObject(
      denied,
    );
    expect(await core.plugin(providerId, "probe")).toEqual(deniedCalls);
    for (const [plugin, job] of [
      [providerId, "job"],
      [tool, "reconcile"],
    ]) {
      const { id } = await core.call("jobs.run", { plugin, job });
      for (let i = 0; i < 100; i++) {
        const run = (await core.call("jobs.list", { plugin })).runs[0];
        if (run.id === id && run.status === "completed") {
          expect(run.result).toEqual(
            plugin === providerId
              ? deniedCalls
              : {
                  tools: "permission_denied",
                  provider: "permission_denied",
                },
          );
          break;
        }
        if (i === 99) throw Error(JSON.stringify(run));
        await Bun.sleep(20);
      }
    }
    const session = await core.plugin(tool, "session");
    expect(await core.plugin(tool, "decide", { session })).toBe(true);
    await core.call("plugins.enable", { id: tool, enabled: false });
    await core.call("plugins.enable", { id: tool, enabled: true });
    expect(await core.plugin(tool, "decide", { session })).toBe(false);
    const active = await core.plugin(tool, "session");
    await core.stop();
    core = start(profile, file);
    expect(await core.plugin(tool, "decide", { session: active })).toBe(false);
  } finally {
    await core.stop();
  }
});

test("turns submitted by jobs keep only their owner's tool across nested RPC and the queue", async () => {
  const core = start(newProfile(), file);
  try {
    const { chat } = await core.open();
    const input = { chatId: chat.id, providerId };
    const waiting = await core.conversation("send", {
      ...input,
      text: "ask",
      operationId: "hold",
    });
    const { interactionId } = await core.waitFor(
      waiting.id,
      "waiting_for_input",
    );
    const submit = async (plugin: string, job: string, text: string) => {
      const { id } = await core.call("jobs.run", {
        plugin,
        job,
        params: { ...input, text, operationId: job },
      });
      for (let i = 0; i < 100; i++) {
        const run = (await core.call("jobs.list", { plugin })).runs[0];
        if (run.id === id && run.status === "completed") return run.result;
        if (run.status === "failed") throw Error(run.error);
        await Bun.sleep(20);
      }
      throw Error("Job timed out");
    };
    const queued = await submit(providerId, "job", "disabled");
    expect(queued.status).toBe("queued");
    await core.call("turns.respond", {
      turnId: waiting.id,
      interactionId,
      answer: "yes",
    });
    expect(await answer(core, queued.id)).toEqual({
      count: 0,
      error: "permission_denied",
    });
    const own = await submit(tool, "reconcile", "child");
    expect((await answer(core, own.id)).count).toBe(1);
  } finally {
    await core.stop();
  }
});

test("new worktrees are confined to a fresh sibling path and branch, never scratch or caller paths", async () => {
  const profile = newProfile();
  const repo = join(realpathSync(profile), "project");
  mkdirSync(repo);
  function git(path: string, ...args: string[]) {
    const result = Bun.spawnSync(["git", "-C", path, ...args], {
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
    if (result.exitCode) throw Error(result.stderr.toString());
    return result.stdout.toString().trim();
  }
  git(repo, "init", "--quiet", "--template=");
  git(
    repo,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "--quiet",
    "-m",
    "Initial fixture",
  );
  const core = start(profile, file);
  try {
    const { project } = await core.plugin("inf.projects", "open", {
      path: repo,
    });
    const create = (slug: string, patch: object = {}) =>
      core.plugin(tool, "worktree", { projectId: project.id, slug, ...patch });
    for (const slug of [
      "../escape",
      "a/b",
      "a.",
      "-b",
      "b-",
      "A",
      "a".repeat(64),
    ]) {
      await expect(create(slug)).rejects.toMatchObject({
        code: "invalid_params",
      });
    }
    await expect(create("test", { path: repo })).rejects.toMatchObject({
      code: "invalid_params",
    });
    const scratch = await core.plugin("inf.projects", "open", {
      scratch: true,
    });
    await expect(
      create("test", { projectId: scratch.project.id }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    const projects = (await core.call("state.snapshot")).projects;
    expect(projects).toContainEqual({ ...project, canCreateWorktree: true });
    expect(projects).toContainEqual({
      ...scratch.project,
      canCreateWorktree: false,
    });
    const direct = (projectId: string, slug: string) =>
      core.plugin("inf.projects", "createWorktree", { projectId, slug });
    await expect(direct(scratch.project.id, "review")).rejects.toMatchObject({
      code: "invalid_params",
    });
    await expect(direct(project.id, "../escape")).rejects.toMatchObject({
      code: "invalid_params",
    });
    const created = await direct(project.id, "review");
    expect(created.isWorktree).toBe(true);
    expect(scratch.workspace.isWorktree).toBe(false);
    expect(created.path).toBe(`${repo}-review`);
    expect(git(created.path, "branch", "--show-current")).toBe("inf/review");
    await expect(direct(project.id, "review")).rejects.toMatchObject({
      code: "workspace_conflict",
    });
    const workspace = await create("demo");
    expect(workspace.path).toBe(`${repo}-demo`);
    expect(workspace.projectId).toBe(project.id);
    expect(git(workspace.path, "branch", "--show-current")).toBe("inf/demo");
    await expect(create("demo")).rejects.toMatchObject({
      code: "workspace_conflict",
    });
    expect((await core.call("state.snapshot")).workspaces).toContainEqual(
      workspace,
    );
  } finally {
    await core.stop();
  }
});
