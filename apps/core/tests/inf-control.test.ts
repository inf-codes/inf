import { expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { buildPlugin } from "../../../packages/plugin-sdk/build";
import { catalog, newProfile, start } from "./harness";

const id = "inf.inf-control";
const provider = "fixture.control-agent";
function api(core: ReturnType<typeof start>) {
  const call = (method: string, input = {}) => core.plugin(id, method, input);
  return {
    call,
    request: (chatId: string, args: object, operationId?: string) =>
      call("request", { chatId, arguments: args, operationId }),
    read: () => call("overview"),
  };
}

test("Agent Graph is opt-in per computer and its switch preserves Inf Control", async () => {
  const graph = "inf.agent-graph";
  const profile = newProfile();
  let core = start(profile);
  const view = async (id: string) =>
    (await core.call("views.list")).views.find(
      (row: { id: string }) => row.id === id,
    );
  try {
    expect(await view(graph)).toMatchObject({
      enabled: false,
      required: false,
      bundled: true,
      bundledPermissions: [
        "identity.read",
        "chats.read",
        "rpc:inf.inf-control/overview",
      ],
    });
    expect(await view(id)).toMatchObject({ enabled: true, unified: true });
    await api(core).call("configure", { limit: 8, expectedRevision: 0 });
    await core.call("views.enable", { id: graph, enabled: true });
    await core.stop();
    core = start(profile);
    expect((await view(graph)).enabled).toBe(true);
    await core.call("views.enable", { id: graph, enabled: false });
    expect((await view(graph)).enabled).toBe(false);
    expect((await view(id)).enabled).toBe(true);
    expect((await api(core).read()).limit).toBe(8);
  } finally {
    await core.stop();
  }
});

test("Inf Control returns scoped headers, checks aliases, attributes, duplicates and review decisions", async () => {
  const core = start();
  try {
    await core.useEchoFixture();
    const { chat, project } = await core.open("Leader");
    const { request, call, read } = api(core);
    const act = (args: object, op?: string) => request(chat.id, args, op);
    expect((await act({ action: "providers" })).items).toEqual([
      { id: "inf.provider-test", name: "Local echo" },
    ]);
    const projects = await act({ action: "projects" });
    expect(JSON.stringify(projects)).not.toContain(project.path);
    const first = await act(
      { action: "create", title: "Notes", project: projects.items[0].id },
      "same",
    );
    expect(
      await act(
        { action: "create", title: "Notes", project: projects.items[0].id },
        "same",
      ),
    ).toEqual(first);
    await expect(
      act({ action: "create", title: "Other" }, "same"),
    ).rejects.toMatchObject({ code: "operation_conflict" });
    await act({ action: "create", title: "Notes" });
    expect(
      (await core.conversation("list")).every(
        (item: { parentChatId?: string }) => !item.parentChatId,
      ),
    ).toBe(true);
    await expect(act({ action: "open", chat: "Notes" })).rejects.toMatchObject({
      code: "ambiguous_target",
    });
    const target = first.chat.id;
    expect(target).toMatch(/^chat\/[a-f0-9]+\/.+/);
    const list = await act({ action: "list", query: "note" });
    expect(list.total).toBe(2);
    expect(JSON.stringify(list)).not.toContain(project.path);
    for (const action of ["pin", "unpin", "archive", "restore", "open"])
      await act({ action, chat: target });
    expect((await act({ action: "info", chat: target })).chat).toMatchObject({
      archived: false,
      pinned: false,
    });
    await expect(act({ action: "info", message: "bad" })).rejects.toMatchObject(
      { code: "invalid_params" },
    );
    await expect(call("tool.run", { chatId: chat.id })).rejects.toMatchObject({
      code: "permission_denied",
    });
    expect(await act({ action: "archive", chat: "current" })).toEqual({
      status: "awaiting_confirmation",
      sent: false,
    });
    const [proposal] = (await read()).proposals;
    const decide = (proof: string) =>
      call("decide", { proof, id: proposal.id, approve: true });
    await expect(decide("fake")).rejects.toMatchObject({
      code: "stale_review",
    });
    expect((await decide(proposal.proof)).chat.archived).toBe(true);
    await expect(decide(proposal.proof)).rejects.toMatchObject({
      code: "stale_review",
    });
  } finally {
    await core.stop();
  }
});

test("Inf Control queues busy recipients, refuses fake finals and preserves the chain's stop and quota", async () => {
  const core = start();
  try {
    await core.useEchoFixture();
    const leader = (await core.open("Leader")).chat.id;
    const worker = (await core.open("Worker")).chat.id;
    const { request, call, read } = api(core);
    const config = (limit: number, expectedRevision: number) =>
      call("configure", { limit, expectedRevision });
    await config(0, 0);
    const send = () =>
      request(leader, { action: "send", chat: worker, message: "check" });
    await expect(send()).rejects.toMatchObject({ code: "messaging_off" });
    await expect(config(4, 0)).rejects.toMatchObject({
      code: "revision_conflict",
    });
    await config(4, 1);
    const busy = await core.conversation("send", {
      chatId: worker,
      text: "/wait",
      operationId: "hold",
    });
    const { taskId, status } = await send();
    expect(status).toBe("pending");
    const reply = (chatId: string, final = false) =>
      request(chatId, {
        action: "reply",
        task: taskId,
        message: "follow up",
        final,
      });
    await expect(reply(worker, true)).rejects.toMatchObject({
      code: "not_assigned",
    });
    await core.conversation("cancel", { turnId: busy.id });
    for (
      let i = 0;
      i < 60 && (await read()).deliveries[0].status !== "completed";
      i++
    )
      await Bun.sleep(100);
    expect((await read()).deliveries[0].status).toBe("completed");
    await reply(worker);
    await reply(leader);
    await reply(worker);
    await expect(reply(leader)).rejects.toMatchObject({ code: "task_limit" });
    const result = await request(leader, { action: "tasks" });
    expect(
      result.items.every(
        (r: { limit: number; used: number }) => r.limit === 4 && r.used === 4,
      ),
    ).toBe(true);
    await call("stop", { taskId });
    await expect(reply(worker)).rejects.toMatchObject({ code: "task_closed" });
    expect(
      (await read()).deliveries.every((r: { stopped: boolean }) => r.stopped),
    ).toBe(true);
  } finally {
    await core.stop();
  }
}, 15000);

test("turn provenance distinguishes identical prompts and survives nested forks", async () => {
  const core = start();
  try {
    await core.useEchoFixture();
    const leader = (await core.open("Leader")).chat.id;
    const worker = (await core.open("Worker")).chat.id;
    await api(core).request(leader, {
      action: "send",
      chat: worker,
      message: "Check the queue",
    });
    const { turns, messages } = await core.call("state.snapshot");
    const [assigned] = turns;
    expect(assigned.initiator).toBe(id);
    await core.waitFor(assigned.id, "completed");
    const prompt = {
      chatId: worker,
      text: messages[0].text,
      operationId: "private-operation",
    };
    await expect(
      core.conversation("send", { ...prompt, initiator: id }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    const copy = await core.conversation("send", prompt);
    expect(copy.initiator).toBe("inf.conversation");
    await core.waitFor(copy.id, "completed");
    let chatId = worker;
    let turnId = copy.id;
    for (const operationId of ["branch", "nested-branch"]) {
      const fork = await core.conversation("fork", {
        chatId,
        turnId,
        operationId,
      });
      chatId = fork.id;
      const page = await core.conversation("page", { chatId });
      expect(page.turns).toMatchObject([
        { initiator: id },
        { initiator: "inf.conversation" },
      ]);
      for (const turn of page.turns)
        expect(turn).not.toHaveProperty("operationId");
      expect(page.messages[0].text).toBe(messages[0].text);
      expect(page.messages[2].text).toBe(messages[0].text);
      turnId = page.turns[1].id;
    }
  } finally {
    await core.stop();
  }
});

test.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "Inf Control creates and reuses an approved Git worktree as the Codex working folder",
  async () => {
    const profile = realpathSync(newProfile());
    const repo = join(profile, "project");
    const destination = `${repo}-verify`;
    mkdirSync(repo);
    function git(...args: string[]) {
      const result = Bun.spawnSync(["git", "-C", repo, ...args], {
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
      });
      if (result.exitCode) throw Error(result.stderr.toString());
    }
    git("init", "--quiet", "--template=", "--initial-branch=main");
    git(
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
    const providerId = "inf.provider-codex";
    const path = join(profile, "codex");
    await Bun.write(
      path,
      `#!${process.execPath} --no-env-file
import assert from "node:assert/strict";
const emit = frame => console.log(JSON.stringify(frame));
const threadId = "local-thread", turnId = "local-turn";
for await (const line of console) {
  const {method, id, params} = JSON.parse(line);
  if (method === "initialize") emit({id, result: {}});
  if (method === "thread/start") {
    assert.equal(params.cwd, process.cwd());
    assert.equal(params.sandbox, "read-only");
    emit({id, result: {thread: {id: threadId}}});
  }
  if (method === "turn/start") {
    assert.equal(params.cwd, process.cwd());
    emit({id, result: {turn: {id: turnId}}});
    emit({method: "item/agentMessage/delta", params: {threadId, turnId, itemId: "cwd", delta: process.cwd()}});
    emit({method: "turn/completed", params: {threadId, turnId, turn: {id: turnId, status: "completed"}}});
  }
}
`,
    );
    await chmod(path, 0o700);
    const core = start(profile);
    try {
      await core.call("binaries.bind", {
        plugin: providerId,
        binary: "codex",
        path,
      });
      const { chat, project } = await core.plugin("inf.projects", "open", {
        path: repo,
      });
      const { request, read, call } = api(core);
      const branch = (workspaceId: string) =>
        core.plugin("inf.files", "branch", { workspaceId });
      const delegate = async (worktree: string, title: string) => {
        const proposal = await request(chat.id, {
          action: "start",
          provider: providerId,
          title,
          message: "Report your working directory",
          worktree,
        });
        expect(proposal.status).toBe("awaiting_confirmation");
        const [review] = (await read()).proposals;
        expect(review.workspacePath).toBe(destination);
        const creating = worktree.startsWith("new:");
        expect(review.branch).toBe(creating ? "inf/verify" : undefined);
        expect(existsSync(destination)).toBe(!creating);
        const { chatId } = await call("decide", {
          id: review.id,
          proof: review.proof,
          approve: true,
        });
        const { turns } = await core.conversation("page", { chatId });
        expect(turns).toHaveLength(1);
        await core.waitFor(turns[0].id, "completed");
        const history = await core.conversation("history", { chatId });
        expect(history[1]).toMatchObject({
          role: "assistant",
          text: destination,
        });
        return chatId;
      };
      const first = await delegate("new:verify", "Worker");
      const { items } = await request(chat.id, { action: "worktrees" });
      expect(items).toHaveLength(2);
      const linked = items.find(
        (item: { name: string }) => item.name === "project-verify",
      );
      expect(linked.current).toBe(false);
      const second = await delegate(linked.id, "Reviewer");
      expect(second).not.toBe(first);
      const state = await core.call("state.snapshot");
      expect(state.workspaces).toHaveLength(2);
      const selected = state.workspaces.find(
        (ws: { path: string }) => ws.path === destination,
      );
      expect(selected.projectId).toBe(project.id);
      expect(
        state.chats.every(
          (item: { parentChatId?: string }) => !item.parentChatId,
        ),
      ).toBe(true);
      for (const id of [first, second])
        expect(state.chats).toContainEqual(
          expect.objectContaining({ id, workspaceId: selected.id }),
        );
      expect(await branch(selected.id)).toEqual({ branch: "inf/verify" });
      expect(await branch(chat.workspaceId)).toEqual({ branch: "main" });
    } finally {
      await core.stop();
    }
  },
  15000,
);

test("unanswered reviews are invalidated on disable and restart", async () => {
  let core = start();
  try {
    const { chat } = await core.open();
    const proposal = async () => {
      await api(core).request(chat.id, { action: "archive", chat: "current" });
      const [item] = (await api(core).read()).proposals;
      return { id: item.id, proof: item.proof, approve: true };
    };
    const old = await proposal();
    await core.call("plugins.enable", { id, enabled: false });
    await expect(api(core).read()).rejects.toMatchObject({
      code: "plugin_disabled",
    });
    await core.call("plugins.enable", { id, enabled: true });
    await expect(api(core).call("decide", old)).rejects.toMatchObject({
      code: "stale_review",
    });
    const next = await proposal();
    await core.stop();
    core = start(core.profile);
    expect((await api(core).read()).proposals).toEqual([]);
    await expect(api(core).call("decide", next)).rejects.toMatchObject({
      code: "stale_review",
    });
  } finally {
    await core.stop();
  }
});

async function agentCatalog() {
  const dir = newProfile();
  await Bun.write(
    join(dir, "plugin.json"),
    JSON.stringify({
      id: provider,
      version: "1.0.0",
      entries: { server: "server.ts" },
      permissions: ["provider.run"],
      provider: { id: provider, name: "Test agent" },
      methods: ["provider.run", "provider.respond"],
    }),
  );
  await Bun.write(
    join(dir, "server.ts"),
    `
 import {definePlugin} from "@inf.codes/plugin-sdk/server";
 export default definePlugin(ctx=>ctx.providers.register({
   async run(input){
     const doCall=(args,fallback=false)=>ctx.turn.callTool({name:"inf_control",callId:"one",arguments:args,fallback});
     let result;
     if(input.text==="manage")result=await doCall({action:"start",title:"Delegate",message:"Summarize"});
     else if(input.text==="fallback")result=await doCall({action:"rename",chat:"current",title:"Confirmed"},true);
     else if(input.text.includes("assignment"))result=await doCall({action:"reply",message:"Summary",final:true});
     else return {status:"completed"};
     await ctx.turn.delta({text:JSON.stringify(result)});
     return {status:"completed"};
   },
   respond(){return {status:"completed"}}
 }));
 `,
  );
  await buildPlugin(dir);
  const file = join(dir, "catalog.json");
  await Bun.write(
    file,
    JSON.stringify([
      ...(await Bun.file(catalog).json()),
      {
        manifest: await Bun.file(join(dir, "dist/plugin.json")).json(),
        source: await Bun.file(join(dir, "dist/server.js")).text(),
      },
    ]),
  );
  return file;
}
test("a live tool can delegate, receive a bound final report, archive only its own worker, and review fallback", async () => {
  const core = start(newProfile(), await agentCatalog());
  try {
    const { chat } = await core.open("Leader");
    const { call, read } = api(core);
    await call("configure", { autoArchive: true, expectedRevision: 0 });
    async function send(text: string) {
      const turn = await core.conversation("send", {
        providerId: provider,
        operationId: text,
        chatId: chat.id,
        text,
      });
      await core.waitFor(turn.id, "completed");
    }
    await send("manage");
    for (let i = 0; i < 80; i++) {
      const snapshot = await core.call("state.snapshot");
      if (snapshot.chats.some((c: { archived: boolean }) => c.archived)) break;
      await Bun.sleep(100);
    }
    const state = await core.call("state.snapshot");
    expect(state.turns[1].initiator).toBe(`${provider}/${id}`);
    expect(state.chats[1]).toMatchObject({
      id: state.turns[1].chatId,
      parentChatId: chat.id,
      workspaceId: chat.workspaceId,
    });
    expect(state.turns.map((t: { status: string }) => t.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    expect(state.chats.map((c: { archived: boolean }) => c.archived)).toEqual([
      false,
      true,
    ]);
    const [report, assignment] = (await read()).deliveries;
    expect(report).toMatchObject({
      taskId: assignment.taskId,
      chainId: assignment.chainId,
      final: true,
      to: chat.id,
      text: "Summary",
    });
    await send("fallback");
    const [review] = (await read()).proposals;
    expect(review).toMatchObject({ newTitle: "Confirmed", action: "rename" });
    await call("decide", { id: review.id, proof: review.proof, approve: true });
    expect((await core.conversation("get", { chatId: chat.id })).title).toBe(
      "Confirmed",
    );
  } finally {
    await core.stop();
  }
}, 18000);
