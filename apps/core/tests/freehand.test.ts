import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { newProfile, productionCatalog, start } from "./harness";

const providerId = "inf.provider-freehand";

test.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "Freehand requires full access before launch and resumes only its own chat over ACP",
  async () => {
    const profile = newProfile();
    const path = join(profile, "freehand");
    const launched = join(profile, "launched");
    const text = "Describe this workspace.";
    await Bun.write(
      path,
      `#!${process.execPath} --no-env-file
import assert from "node:assert/strict";
await Bun.write(${JSON.stringify(launched)}, "yes");
assert.deepEqual(process.argv.slice(2), ["acp"]);
const emit = frame => console.log(JSON.stringify({jsonrpc:"2.0", ...frame}));
let sessionId;
let loaded = false;
const update = (update, target = sessionId) =>
  emit({method:"session/update", params:{sessionId:target, update}});
const chunk = (text, target) =>
  update({sessionUpdate:"agent_message_chunk", content:{type:"text", text}}, target);
for await (const line of console) {
  const {id, method, params} = JSON.parse(line);
  const reply = result => emit({id, result});
  if (method === "initialize") {
    assert.equal(params.protocolVersion, 1);
    assert.deepEqual(params.clientCapabilities, {});
    reply({protocolVersion:1, agentCapabilities:{loadSession:true}});
  } else if (method === "session/new" || method === "session/load") {
    assert.equal(params.cwd, process.cwd());
    assert.deepEqual(params.mcpServers, []);
    loaded = method === "session/load";
    sessionId = loaded ? params.sessionId : crypto.randomUUID();
    if (loaded) chunk("replayed history");
    reply(loaded ? {} : {sessionId});
  } else if (method === "session/prompt") {
    assert.equal(params.sessionId, sessionId);
    assert.deepEqual(params.prompt, [{type:"text", text:${JSON.stringify(text)}}]);
    chunk("unrelated response", "another-session");
    chunk(loaded ? "Loaded " : "New ");
    const command = {toolCallId:"shell", kind:"execute", title:"pwd"};
    update({...command, sessionUpdate:"tool_call", status:"in_progress"});
    update({toolCallId:command.toolCallId, sessionUpdate:"tool_call_update", status:"completed",
      content:[{type:"content", content:{type:"text", text:process.cwd()}}]});
    chunk(sessionId);
    reply({stopReason:"end_turn"});
  } else throw Error("Unexpected ACP method: " + method);
}
`,
    );
    await chmod(path, 0o700);
    const core = start(profile, productionCatalog);
    try {
      await core.call("binaries.bind", {
        plugin: providerId,
        binary: "freehand",
        path,
      });
      const { chat, workspace } = await core.plugin("inf.projects", "open", {
        scratch: true,
      });
      await expect(
        core.conversation("setDefaultProvider", {
          providerId,
          expectedRevision: 0,
        }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      await expect(
        core.conversation("setProvider", { chatId: chat.id, providerId }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      const { items } = await core.plugin("inf.inf-control", "request", {
        chatId: chat.id,
        arguments: { action: "providers" },
      });
      expect(items).toContainEqual({ id: providerId, name: "Freehand" });
      async function send(chatId: string, options: object, status: string) {
        const { id } = await core.conversation("send", {
          chatId,
          providerId,
          text,
          operationId: crypto.randomUUID(),
          ...options,
        });
        return core.waitFor(id, status);
      }
      for (const options of [
        {},
        { permission: "read-only" },
        { permission: "workspace-write" },
        { permission: "auto" },
        { permission: "full", model: "unsupported" },
      ]) {
        await send(chat.id, options, "failed");
        expect(await Bun.file(launched).exists()).toBe(false);
      }

      async function prompt(chatId: string, prefix: "New " | "Loaded ") {
        const result = await send(chatId, { permission: "full" }, "completed");
        expect(result.activities).toMatchObject([
          {
            id: "shell",
            kind: "Command",
            title: "pwd",
            status: "completed",
            detail: workspace.path,
            offset: prefix.length,
          },
        ]);
        const history = await core.conversation("history", { chatId });
        const reply: string = history.at(-1).text;
        expect(reply.startsWith(prefix)).toBe(true);
        const sessionId = reply.slice(prefix.length);
        expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
        return sessionId;
      }
      const first = await prompt(chat.id, "New ");
      const automation = (method: string, input: object = {}) =>
        core.plugin("inf.automation", method, input);
      const plan = {
        source: chat.id,
        requestId: "freehand-automation",
        plan: {
          title: "Review",
          timezone: "UTC",
          target: "new",
          schedule: { kind: "delay", minutes: 15 },
          steps: [text],
        },
      };
      await expect(automation("create", plan)).rejects.toMatchObject({
        code: "invalid_params",
      });
      const task = await automation("create", {
        ...plan,
        freehandFullAccess: true,
      });
      expect(task.agent).toMatchObject({
        provider: providerId,
        permission: "full",
      });
      await automation("runNow", { id: task.id, version: task.version });
      await expect
        .poll(async () => (await automation("tasks"))[0]?.recent[0]?.status, {
          timeout: 6000,
        })
        .toBe("completed");
      const chatId = (await automation("tasks"))[0].recent[0].chatId;
      expect(chatId).not.toBe(chat.id);
      const { turns } = await core.conversation("page", { chatId });
      expect(turns).toMatchObject([
        { providerId, permission: "full", status: "completed" },
      ]);
      expect(
        (await core.conversation("getProvider", { chatId })).providerId,
      ).not.toBe(providerId);
      const other = await core.plugin("inf.projects", "chat", {
        workspaceId: chat.workspaceId,
      });
      expect(await prompt(other.id, "New ")).not.toBe(first);
      expect(await prompt(chat.id, "Loaded ")).toBe(first);
    } finally {
      await core.stop();
    }
  },
  15000,
);

test.skipIf(process.platform === "win32")(
  "Inf Control reviews each Freehand delivery and accepts a worker's final report after a command",
  async () => {
    const core = start();
    const path = join(core.profile, "freehand");
    const control = (method: string, input: object = {}) =>
      core.plugin("inf.inf-control", method, input);
    try {
      await Bun.write(
        path,
        `#!${process.execPath} --no-env-file
import assert from "node:assert/strict";
const emit = frame => console.log(JSON.stringify({jsonrpc:"2.0", ...frame}));
const sessionId = "worker";
const update = update => emit({method:"session/update",params:{sessionId,update}});
for await (const line of console) {
  const {id, method, params} = JSON.parse(line);
  const reply = result => emit({id, result});
  if (method === "initialize") reply({protocolVersion:1, agentCapabilities:{}});
  else if (method === "session/new") reply({sessionId});
  else if (method === "session/prompt") {
    const prompt = params.prompt.map(p => p.text).join(" ");
    assert.ok(prompt.includes("Review this workspace."));
    const marker = prompt.match(/INF_CONTROL [a-f0-9]{32} /)?.[0];
    assert.ok(marker, "The assigned worker needs the reply tool");
    update({sessionUpdate:"tool_call", toolCallId:"pwd",kind:"execute",title:"pwd",status:"completed"});
    const report = {action:"reply",final:true,message:"Worker report."};
    update({sessionUpdate:"agent_message_chunk", content:{type:"text",text:marker + JSON.stringify(report)}});
    reply({stopReason:"end_turn"});
  } else throw Error(method);
}`,
      );
      await chmod(path, 0o700);
      await core.useEchoFixture();
      await core.call("binaries.bind", {
        plugin: providerId,
        binary: "freehand",
        path,
      });
      const { chat } = await core.plugin("inf.projects", "open", {
        scratch: true,
        title: "Coordinator",
      });
      const request = (args: object) =>
        control("request", { chatId: chat.id, arguments: args });
      const review = async (args: object) => {
        expect(await request(args)).toEqual({
          status: "awaiting_confirmation",
          sent: false,
        });
        const [proposal] = (await control("overview")).proposals;
        expect(proposal).toMatchObject({
          provider: providerId,
          fullAccess: true,
          message: "Review this workspace.",
        });
        return (approve: boolean) =>
          control("decide", {
            id: proposal.id,
            proof: proposal.proof,
            approve,
          });
      };
      const startTask = {
        action: "start",
        title: "Worker",
        provider: "freehand",
        message: "Review this workspace.",
      };
      const decline = await review(startTask);
      await decline(false);
      expect((await core.call("state.snapshot")).turns).toHaveLength(0);
      const accept = await review(startTask);
      const task = await accept(true);
      await expect(accept(true)).rejects.toMatchObject({
        code: "stale_review",
      });
      const page = async () =>
        core.conversation("page", { chatId: task.chatId });
      await expect
        .poll(async () => (await page()).turns[0]?.status)
        .toBe("completed");
      expect((await page()).turns[0]).toMatchObject({
        providerId,
        permission: "full",
      });
      await expect
        .poll(async () => (await control("overview")).deliveries[0]?.final)
        .toBe(true);
      const [report] = (await control("overview")).deliveries;
      expect(report).toMatchObject({
        to: chat.id,
        text: "Worker report.",
        provider: "inf.provider-test",
      });
      const followup = await review({
        action: "send",
        chat: task.chatId,
        message: startTask.message,
      });
      await core.conversation("setProvider", {
        chatId: task.chatId,
        providerId: "inf.provider-test",
      });
      await expect(followup(true)).rejects.toMatchObject({
        code: "stale_review",
      });
      expect((await page()).turns).toHaveLength(1);
      const empty = await request({
        action: "create",
        title: "Later",
        provider: "freehand",
      });
      const later = await review({
        action: "send",
        chat: empty.chat.id,
        message: startTask.message,
      });
      await later(false);
    } finally {
      await core.stop();
    }
  },
  15000,
);
