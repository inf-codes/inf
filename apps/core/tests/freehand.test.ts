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
      const { revision } = await core.conversation("setDefaultProvider", {
        providerId,
        expectedRevision: 0,
      });
      expect((await core.conversation("getProvider", {})).providerId).toBe(
        providerId,
      );
      await expect(
        core.conversation("send", {
          chatId: chat.id,
          text,
          operationId: "implicit",
          permission: "full",
        }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      expect(await Bun.file(launched).exists()).toBe(false);
      await core.conversation("setDefaultProvider", {
        providerId: "inf.provider-codex",
        expectedRevision: revision,
      });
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
        { permission: "full", model: "--api-base" },
        { permission: "full", model: "model with spaces" },
        { permission: "full", effort: "invalid" },
        { permission: "full", serviceTier: "fast" },
        { permission: "full", sessionOptions: { thinking: true } },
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
if (process.argv[2] === "models") {
  console.log("fh-worker  (Worker model)");
  console.log("fh-later  (Other model)");
  process.exit(0);
}
assert.deepEqual(process.argv.slice(2), ["--model", process.argv[3], "acp"]);
assert.ok(["fh-worker", "fh-later"].includes(process.argv[3]));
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
      expect(
        (await request({ action: "models", provider: "freehand" })).items,
      ).toEqual([
        { id: "fh-worker", name: "Worker model" },
        { id: "fh-later", name: "Other model" },
      ]);
      const review = async (args: object, model?: string) => {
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
        expect(proposal.model).toBe(model);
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
        model: "fh-worker",
        message: "Review this workspace.",
      };
      await expect(
        request({ ...startTask, model: "missing" }),
      ).rejects.toMatchObject({ code: "model_unavailable" });
      const decline = await review(startTask, startTask.model);
      await decline(false);
      expect((await core.call("state.snapshot")).turns).toHaveLength(0);
      const accept = await review(startTask, startTask.model);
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
        model: startTask.model,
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
      const send = {
        action: "send",
        chat: task.chatId,
        message: startTask.message,
      };
      const repeat = await review(send, startTask.model);
      await repeat(true);
      await expect
        .poll(async () => (await page()).turns[1])
        .toMatchObject({
          providerId,
          model: startTask.model,
          permission: "full",
          status: "completed",
        });
      const followup = await review(send, startTask.model);
      await core.conversation("setProvider", {
        chatId: task.chatId,
        providerId: "inf.provider-test",
      });
      await expect(followup(true)).rejects.toMatchObject({
        code: "stale_review",
      });
      expect((await page()).turns).toHaveLength(2);
      const empty = await request({
        action: "create",
        title: "Later",
        provider: "freehand",
        model: "fh-later",
      });
      const later = await review(
        { action: "send", chat: empty.chat.id, message: startTask.message },
        "fh-later",
      );
      const { chatId } = await later(true);
      await expect
        .poll(
          async () => (await core.conversation("page", { chatId })).turns[0],
        )
        .toMatchObject({
          providerId,
          model: "fh-later",
          permission: "full",
          status: "completed",
        });
      expect(await core.conversation("getProvider", { chatId })).toMatchObject({
        providerId: "inf.provider-test",
        revision: 0,
      });
      // Old recipient hints store only the provider. They still require review.
      const legacy = await request({
        action: "create",
        title: "CLI default",
        provider: "freehand",
      });
      const useDefault = await review({
        action: "send",
        chat: legacy.chat.id,
        message: startTask.message,
      });
      await useDefault(false);
    } finally {
      await core.stop();
    }
  },
  15000,
);

test.skipIf(process.platform === "win32")(
  "Freehand uses CLI model IDs, resumes matching sessions and carries only its own completed text across switches",
  async () => {
    const core = start();
    const path = join(core.profile, "freehand");
    const log = join(core.profile, "requests.jsonl");
    try {
      await Bun.write(
        path,
        `#!${process.execPath} --no-env-file
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "models") {
  console.log("org/alpha:1  (Alpha One)");
  console.log("beta");
  console.log("beta  (Duplicate)");
  console.log("--other-flag");
  console.log("bad slug");
  console.log("gamma  (Gamma (experimental))");
  process.exit(0);
}
let sessionId;
for await (const line of console) {
  const {id, method, params} = JSON.parse(line);
  const emit = frame => console.log(JSON.stringify({jsonrpc:"2.0", ...frame}));
  if (method === "initialize") emit({id, result:{protocolVersion:1, agentCapabilities:{loadSession:true}}});
  else if (method === "session/new" || method === "session/load") {
    sessionId = params.sessionId ?? crypto.randomUUID();
    emit({id,result:params.sessionId ? {} : {sessionId}});
  } else if (method === "session/prompt") {
    const prompt = params.prompt.map(p => p.text);
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({args,sessionId,prompt}) + "\\n");
    if (prompt.includes("Reject this switch")) {
      emit({id,error:{code:-32000,message:"Rejected"}});
      continue;
    }
    emit({method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk", content:{type:"text",text:"Answer"}}}});
    emit({id,result:{stopReason:"end_turn"}});
  } else throw Error(method);
}`,
      );
      await chmod(path, 0o700);
      await core.call("binaries.bind", {
        plugin: providerId,
        binary: "freehand",
        path,
      });
      const { models } = await core.plugin(providerId, "catalog");
      expect(models).toMatchObject([
        {
          id: "org/alpha:1",
          name: "Alpha One",
          default: false,
          supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
        },
        { id: "beta", name: "beta" },
        { id: "gamma", name: "Gamma (experimental)" },
      ]);
      const { chat } = await core.plugin("inf.projects", "open", {
        scratch: true,
      });
      const send = async (
        text: string,
        options: object,
        status = "completed",
      ) => {
        const { id } = await core.conversation("send", {
          chatId: chat.id,
          providerId,
          text,
          permission: "full",
          operationId: crypto.randomUUID(),
          ...options,
        });
        return core.waitFor(id, status);
      };
      const alpha = { model: "org/alpha:1", effort: "high" };
      const beta = { model: "beta", effort: "high" };
      await send("First", alpha);
      await send("Private to echo", {
        providerId: "inf.provider-test",
        permission: "read-only",
      });
      await send("Reject this switch", beta, "failed");
      await send("Continue", alpha);
      await send("Change models", beta);
      await send("Change effort", { ...beta, effort: "low" });
      await send("Use the CLI defaults", {});
      const requests = (await Bun.file(log).text())
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(requests).toHaveLength(6);
      const [first, failed, resumed, changed, low, defaults] = requests;
      expect(first.args).toEqual([
        "--model",
        alpha.model,
        "--effort",
        "high",
        "acp",
      ]);
      expect(failed.sessionId).not.toBe(first.sessionId);
      expect(resumed.sessionId).toBe(first.sessionId);
      expect(resumed.prompt).toEqual(["Continue"]);
      expect(changed.args).toEqual([
        "--model",
        "beta",
        "--effort",
        "high",
        "acp",
      ]);
      expect(changed.sessionId).not.toBe(first.sessionId);
      expect(changed.prompt).toHaveLength(2);
      expect(JSON.parse(changed.prompt[0].split("\n")[1])).toEqual([
        { role: "user", text: "First" },
        { role: "assistant", text: "Answer" },
        { role: "user", text: "Continue" },
        { role: "assistant", text: "Answer" },
      ]);
      expect(changed.prompt[1]).toBe("Change models");
      expect(low.args).toEqual(["--model", "beta", "--effort", "low", "acp"]);
      expect(low.sessionId).not.toBe(changed.sessionId);
      expect(defaults.args).toEqual(["acp"]);
      expect(defaults.sessionId).not.toBe(low.sessionId);
      await send("Schedule this", alpha);
      const task = await core.plugin("inf.automation", "create", {
        source: chat.id,
        requestId: "chosen-model",
        freehandFullAccess: true,
        plan: {
          title: "Review",
          timezone: "UTC",
          target: "new",
          schedule: { kind: "delay", minutes: 15 },
          steps: ["Review"],
        },
      });
      expect(task.agent).toMatchObject({
        provider: providerId,
        permission: "full",
        ...alpha,
      });
    } finally {
      await core.stop();
    }
  },
  15000,
);
