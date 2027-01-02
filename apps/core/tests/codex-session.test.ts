import { expect, test } from "bun:test";
import { appendFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { codexResponse } from "./codex-fixture";
import { newProfile, start } from "./harness";
import { partSize, stagePair } from "./staged-files";

const native = test.skipIf(
  process.platform !== "darwin" && process.platform !== "linux",
);
const providerId = "inf.provider-codex";

// Use the CLI's actual compaction implementation with synthetic token counts.
// Neither the CLI nor Core inherits credentials, user config, MCPs or a repo.
// biome-ignore lint/suspicious/noUndeclaredEnvVars: opt-in local CLI integration
const cli = process.env.INF_TEST_CODEX;
for (const [model, size, limit, tokens, change] of [
  ["gpt-5.4", 64000, 49000, 51100],
  ["gpt-5", 128000, 80000, 45000],
  ["gpt-6.3-astra", 256000, 180000, 196000],
  [
    "gpt-6.3-astra",
    256000,
    180000,
    72000,
    { model: "gpt-6.3-astra", size: 64000, limit: 49000 },
  ],
  [
    "gpt-6.3-astra",
    256000,
    180000,
    72000,
    { model: "gpt-5.4", size: 64000, limit: 49000 },
  ],
] as const) {
  test.skipIf(!cli)(
    `installed Codex uses native compaction for ${model} with window ${size}` +
      (change
        ? ` after switching to ${change.model} with window ${change.size}`
        : ""),
    async () => {
      const home = newProfile();
      const repo = join(home, "workspace");
      expect(Bun.spawnSync(["git", "init", "--quiet", repo]).exitCode).toBe(0);
      const events: {
        prompt: string;
        policy: number;
        native: boolean;
        summary: boolean;
      }[] = [];
      const efforts: string[] = [];
      const references: {
        untrusted: number;
        copies: number;
        private: boolean;
      }[] = [];
      const endpoint = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          if (new URL(request.url).pathname !== "/v1/responses")
            return new Response(null, { status: 404 });
          const data = await request.json();
          const last = data.input.at(-1)?.content?.at(-1)?.text;
          const prompt = last?.startsWith("local-only-") ? last : "compact";
          const history = JSON.stringify(data.input);
          if (prompt !== "compact") {
            efforts.push(data.reasoning?.effort);
            references.push({
              untrusted: data.input.filter(
                (row: { type: string; name?: string }) =>
                  row.type === "function_call_output" &&
                  row.name === "inf_references",
              ).length,
              copies: history.split("Reference for the CLI fixture").length - 1,
              private: history.includes("Private fixture details"),
            });
          }
          events.push({
            prompt,
            policy: history.split("## Inf controls").length - 1,
            native: JSON.stringify(data.tools ?? data.input[0]).includes(
              "inf_control",
            ),
            summary: history.includes("local-summary"),
          });
          return codexResponse(
            data.model,
            events.length,
            prompt === "compact" ? "local-summary" : `reply-${prompt}`,
            {
              inputTokens: events.length === 1 ? tokens : 100,
              interrupt: prompt === "local-only-interrupted",
            },
          );
        },
      });
      const configure = (window: number, threshold: number) =>
        Bun.write(
          join(home, ".codex/config.toml"),
          `model="${model}"
model_reasoning_effort="high"
model_context_window=${window}
model_auto_compact_token_limit=${threshold}
model_provider="fixture"
[model_providers.fixture]
name="Test"
base_url="http://127.0.0.1:${endpoint.port}/v1"
wire_api="responses"
`,
        );
      await configure(size, limit);
      const core = start(newProfile(), undefined, {
        HOME: home,
        PATH: "/usr/bin:/bin",
        LANG: "en_US.UTF-8",
      });
      try {
        await core.call("binaries.bind", {
          plugin: providerId,
          binary: "codex",
          path: cli,
        });
        const { chat } = await core.plugin("inf.projects", "open", {
          path: repo,
          title: "Context",
        });
        await core.plugin("inf.memory", "save", {
          scope: "global",
          name: "fixture",
          summary: "Reference for the CLI fixture",
          details: "Private fixture details",
          reason: "Test provider context",
        });
        const prompts = ["local-only-1", "local-only-2", "local-only-3"];
        const compact = tokens >= (change?.limit ?? limit);
        for (const [index, text] of prompts.entries()) {
          if (change && index === 1) await configure(change.size, change.limit);
          const current = index && change ? change : { model, size, limit };
          const turn = await core.conversation("send", {
            chatId: chat.id,
            providerId,
            ...(index === 0 ? { effort: "low" } : {}),
            ...(change && change.model !== model
              ? { model: current.model }
              : {}),
            text,
            operationId: text,
          });
          const done = await core.waitFor(turn.id, "completed");
          expect(done.model).toBe(current.model);
          expect(done.usage?.used).toBe(index === 0 ? tokens + 5 : 105);
          expect(done.usage?.limit).toBeGreaterThan(current.limit);
          expect(done.usage?.limit).toBeLessThanOrEqual(current.size);
          expect(
            done.activities?.some(
              (a: { kind: string }) => a.kind === "Context",
            ) ?? false,
          ).toBe(compact && index === 1);
        }
        expect(efforts).toEqual(["low", "high", "high"]);
        expect(events.map((e) => e.prompt)).toEqual([
          prompts[0],
          ...(compact ? ["compact"] : []),
          ...prompts.slice(1),
        ]);
        for (const event of events.filter((e) => e.prompt !== "compact")) {
          expect(event.policy).toBe(1);
          expect(event.native).toBeTrue();
          expect(event.summary).toBe(compact && event.prompt !== prompts[0]);
        }
        const history = await core.conversation("history", { chatId: chat.id });
        expect(history.map((m: { text: string }) => m.text)).toEqual(
          prompts.flatMap((p) => [p, `reply-${p}`]),
        );
        if (!compact) {
          const send = async (text: string, status = "completed") => {
            const turn = await core.conversation("send", {
              chatId: chat.id,
              providerId,
              text,
              operationId: text,
            });
            return core.waitFor(turn.id, status);
          };
          const manual = await send("/compact");
          expect(manual.activities).toContainEqual(
            expect.objectContaining({ kind: "Context", status: "completed" }),
          );
          expect(events.map((e) => e.prompt)).toEqual([...prompts, "compact"]);
          await send("local-only-4");
          expect(events.at(-1)).toEqual({
            prompt: "local-only-4",
            policy: 1,
            native: true,
            summary: true,
          });
          const after = await core.conversation("history", { chatId: chat.id });
          expect(
            after.slice(history.length).map((m: { text: string }) => m.text),
          ).toEqual(["/compact", "local-only-4", "reply-local-only-4"]);
          const partial = await send("local-only-interrupted", "failed");
          expect(partial.error).toContain("response_interrupted");
          await send("local-only-5");
          expect(events.slice(5).map((e) => e.prompt)).toEqual([
            "local-only-interrupted",
            "local-only-5",
          ]);
        }
        expect(references).toHaveLength(compact ? 3 : 6);
        for (const data of references)
          expect(data).toEqual({ untrusted: 1, copies: 1, private: false });
      } finally {
        await core.stop();
        endpoint.stop(true);
      }
    },
    30000,
  );
}

// Exercise the real plugin worker, native binding, chat storage and process
// lifetime. The fixture accepts initialize once per PID and logs every input,
// including any accidental retry before the server acknowledged turn/start.
async function fixture(dropConfig = false) {
  const profile = newProfile();
  const path = join(profile, "codex");
  const log = join(profile, "requests");
  await Bun.write(
    path,
    `#!${process.execPath} --no-env-file
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, statSync } from "node:fs";
const send = frame => console.log(JSON.stringify(frame));
let ready = false, threadId, turnId, last;
for await (const line of console) {
  const { id, method, params, result } = JSON.parse(line);
  const reply = result => send({id, result});
  if (method === "initialize") {
    assert(!ready);
    ready = true;
    reply({codexHome:"/local"});
  } else if (method === "config/read") {
    if (${dropConfig}) break;
    assert.equal(params.cwd, process.cwd());
    assert.equal(params.includeLayers, true);
    const version = "sha256:" + (last === "reload config" ? "b" : "a").repeat(64);
    reply({layers:[{version, config:{private:"never publish"}}]});
  } else if (method === "thread/start" || method === "thread/resume") {
    assert(ready);
    if (last === "close before input") break;
    if (last === "stall on resume") await Bun.sleep(30000);
    if (threadId) assert.equal(threadId, params.threadId);
    if (method === "thread/start") {
      assert(params.dynamicTools.some(tool => tool.name === "inf_control"));
      assert(!params.developerInstructions);
    } else assert(params.excludeTurns);
    threadId = params.threadId ?? crypto.randomUUID();
    reply({thread:{id:threadId, status:{type:"idle"}}, model:"local", reasoningEffort:"high"});
  } else if (method === "turn/start") {
    assert.equal(params.threadId, threadId);
    last = params.input.at(-1).text;
    appendFileSync(${JSON.stringify(log)}, last + "\\n");
    if (last === "close after input") break;
    turnId = crypto.randomUUID();
    reply({turn:{id:turnId}});
    const files = last==="attachment check" ? params.input.slice(0,2).map(item => {
      const path=item.type==="text" ? item.text.split(" at local path: ").at(-1) : item.path;
      assert.equal(statSync(path).mode & 0o777, 0o400);
      const bytes=readFileSync(path);
      return {type:item.type, size:bytes.length, hash:new Bun.CryptoHasher("sha256").update(bytes).digest("hex")};
    }) : undefined;
    if(last==="mixed check") {
      assert.equal(params.input[0].text,"notes.txt\\nNotes");
      assert.equal(params.input[1].type,"localImage");
      assert.equal(readFileSync(params.input[1].path).subarray(0,8).toString("hex"),"89504e470d0a1a0a");
    }
    const text = JSON.stringify({pid:process.pid, threadId, turnId, files,
      effort:params.effort, tier:params.serviceTierForTurn,
      policy:params.additionalContext?.inf_tools?.value,
      prefixes:params.additionalContext?.inf_prefixes?.value});
    send({method:"item/completed",params:{threadId,turnId,
      item:{type:"agentMessage",id:"answer",text,phase:"final_answer"}}});
    if (last === "wait") continue;
    if (last === "unfinished command")
      send({method:"item/started",params:{threadId,turnId,item:{
        type:"commandExecution", id:"cmd", command:"example", status:"inProgress"
      }}});
    send({method:"turn/completed",params:{threadId,turn:{id:turnId,status:"completed"}}});
    // Late frames from the previous turn must not leak into its successor.
    send({method:"item/agentMessage/delta",params:{threadId,turnId,itemId:"old",delta:"stale"}});
    send({method:"item/commandExecution/requestApproval",id:55,params:{threadId,turnId,command:"stale"}});
  } else if (id === 55) {
    assert.equal(result.decision,"decline");
  } else if (method === "turn/interrupt") {
    assert.equal(params.turnId,turnId);
    appendFileSync(${JSON.stringify(log)}, "interrupted " + turnId + "\\n");
    break;
  }
}`,
  );
  await chmod(path, 0o700);
  const core = start(profile);
  const bind = () =>
    core.call("binaries.bind", { plugin: providerId, binary: "codex", path });
  const send = (chatId: string, text: string, options: object = {}) =>
    core.conversation("send", {
      chatId,
      text,
      providerId,
      operationId: crypto.randomUUID(),
      ...options,
    });
  async function answer(chatId: string) {
    const messages = await core.conversation("history", { chatId });
    const last = messages.at(-1);
    if (last.role === "assistant") return JSON.parse(last.text);
  }
  async function ask(chatId: string, text: string, options?: object) {
    const turn = await send(chatId, text, options);
    await core.waitFor(turn.id, "completed");
    return answer(chatId);
  }
  const requests = () => Bun.file(log).text();
  return { core, bind, send, ask, answer, requests, path };
}

function stopped(pid: number) {
  expect(() => process.kill(pid, 0)).toThrow(
    expect.objectContaining({ code: "ESRCH" }),
  );
}

native(
  "Codex can run once when the optional config probe closes the stream",
  async () => {
    const { core, bind, ask, requests } = await fixture(true);
    try {
      await bind();
      const { chat } = await core.open();
      const first = await ask(chat.id, "one");
      stopped(first.pid);
      const next = await ask(chat.id, "two");
      expect(next.threadId).toBe(first.threadId);
      stopped(next.pid);
      expect(await requests()).toBe("one\ntwo\n");
    } finally {
      await core.stop();
    }
  },
  15000,
);

native(
  "Codex evicts the least recently used chat and never keeps unfinished work",
  async () => {
    const { core, bind, ask } = await fixture();
    try {
      await bind();
      const chats = [];
      for (let i = 0; i < 5; i++)
        chats.push((await core.open(`Chat ${i}`)).chat.id);
      const pids = [];
      for (const id of chats.slice(0, 4))
        pids.push((await ask(id, "start")).pid);
      expect((await ask(chats[0], "refresh")).pid).toBe(pids[0]);
      const fifth = await ask(chats[4], "newest");
      stopped(pids[1]);
      const active = await ask(chats[0], "unfinished command");
      expect(active.pid).toBe(pids[0]);
      stopped(active.pid);
      await core.call("binaries.unbind", {
        plugin: providerId,
        binary: "codex",
      });
      for (const pid of [pids[2], pids[3], fifth.pid]) stopped(pid);
    } finally {
      await core.stop();
    }
  },
  15000,
);

native(
  "Codex keeps one initialized process per chat and invalidates it on access changes",
  async () => {
    const { core, bind, ask } = await fixture();
    try {
      await bind();
      const { chat: a } = await core.open("One");
      const { chat: b } = await core.open("Two");
      const first = await ask(a.id, "first");
      const other = await ask(b.id, "other");
      expect(other.pid).not.toBe(first.pid);
      expect(other.threadId).not.toBe(first.threadId);
      const next = await ask(a.id, "again");
      expect(next.pid).toBe(first.pid);
      expect(next.threadId).toBe(first.threadId);
      expect(next.turnId).not.toBe(first.turnId);
      expect(next.policy).toBe(first.policy);
      expect(next.policy).toBeTruthy();
      expect(next.policy).not.toContain("Arguments for inf_control");
      expect(next.prefixes).toBeUndefined();
      const fast = await ask(a.id, "quick", {
        effort: "low",
        serviceTier: "fast",
      });
      expect(fast).toMatchObject({
        pid: first.pid,
        effort: "low",
        tier: "priority",
      });
      const before = await ask(a.id, "reload config");
      expect(before.pid).toBe(first.pid);
      expect(before.effort).toBeUndefined();
      expect(before.tier).toBeUndefined();
      const refreshed = await ask(a.id, "after reload");
      expect(refreshed.pid).not.toBe(first.pid);
      expect(refreshed.threadId).toBe(first.threadId);
      stopped(first.pid);
      const write = await ask(a.id, "write", { permission: "workspace-write" });
      expect(write.pid).not.toBe(refreshed.pid);
      expect(write.threadId).toBe(first.threadId);
      stopped(refreshed.pid);
      const older = await ask(a.id, "read");
      stopped(write.pid);
      await core.plugin(providerId, "configure", {
        model: "another",
        expectedRevision: 0,
      });
      const changed = await ask(a.id, "new preference");
      stopped(older.pid);
      expect(changed.threadId).toBe(first.threadId);
      await bind();
      stopped(changed.pid);
      stopped(other.pid);
      const rebound = await ask(a.id, "rebound");
      expect(rebound.threadId).toBe(first.threadId);
      await core.conversation("update", {
        chatId: a.id,
        expectedRevision: a.revision,
        archived: true,
      });
      stopped(rebound.pid);
      const remaining = await ask(b.id, "still here");
      await core.call("plugins.enable", { id: providerId, enabled: false });
      stopped(remaining.pid);
    } finally {
      await core.stop();
    }
  },
  15000,
);

native(
  "Codex recovers a dead idle stream only before input and cancels the current turn",
  async () => {
    const { core, bind, ask, send, answer, requests } = await fixture();
    try {
      await bind();
      const { chat } = await core.open();
      const first = await ask(chat.id, "close before input");
      const next = await ask(chat.id, "recovered");
      expect(next.pid).not.toBe(first.pid);
      expect(next.threadId).toBe(first.threadId);
      const failed = await send(chat.id, "close after input");
      expect((await core.waitFor(failed.id, "failed")).error).toContain(
        "process_closed",
      );
      expect(await requests()).toBe(
        "close before input\nrecovered\nclose after input\n",
      );
      const running = await ask(chat.id, "new request");
      const waiting = await send(chat.id, "wait");
      let active = await answer(chat.id);
      for (let i = 0; i < 100 && !active; i++) {
        await Bun.sleep(20);
        active = await answer(chat.id);
      }
      expect(active.pid).toBe(running.pid);
      expect(active.turnId).not.toBe(running.turnId);
      await core.conversation("cancel", { turnId: waiting.id });
      for (
        let i = 0;
        i < 100 && !(await requests()).includes("interrupted");
        i++
      )
        await Bun.sleep(20);
      expect(await requests()).toEndWith(`interrupted ${active.turnId}\n`);
      const last = await ask(chat.id, "after cancel");
      expect(last.pid).not.toBe(running.pid);
      expect(last.threadId).toBe(first.threadId);
    } finally {
      await core.stop();
    }
  },
  15000,
);

native(
  "Codex bounds an unresponsive resume and verifies the binary even on a warm turn",
  async () => {
    const { core, bind, ask, send, answer, requests, path } = await fixture();
    try {
      await bind();
      const { chat } = await core.open();
      const first = await ask(chat.id, "stall on resume");
      const turn = await send(chat.id, "once");
      await Bun.sleep(5100);
      await core.waitFor(turn.id, "completed");
      const next = await answer(chat.id);
      expect(next.pid).not.toBe(first.pid);
      expect(next.threadId).toBe(first.threadId);
      await appendFile(path, "\n// changed since approval\n");
      const denied = await send(chat.id, "blocked");
      expect((await core.waitFor(denied.id, "failed")).error).toContain(
        "binary_untrusted",
      );
      stopped(next.pid);
      expect(await requests()).toBe("stall on resume\nonce\n");
    } finally {
      await core.stop();
    }
  },
  15000,
);

native(
  "Codex receives staged UTF-8 and image inputs as read-only local files in one request",
  async () => {
    const { core, bind, send, answer, requests } = await fixture();
    try {
      await bind();
      const { chat } = await core.open();
      const operationId = crypto.randomUUID();
      const { attachments, text, png } = await stagePair(
        core,
        chat.id,
        operationId,
      );
      const turn = await send(chat.id, "attachment check", {
        operationId,
        attachments,
      });
      expect(turn.attachmentsChunked).toBe(true);
      await core.waitFor(turn.id, "completed");
      expect((await answer(chat.id)).files).toEqual(
        [text, png].map((file, index) => ({
          type: index === 0 ? "text" : "localImage",
          size: file.length,
          hash: new Bun.CryptoHasher("sha256").update(file).digest("hex"),
        })),
      );
      expect(
        (await send(chat.id, "attachment check", { operationId, attachments }))
          .id,
      ).toBe(turn.id);
      expect(await requests()).toBe("attachment check\n");
      const [page] = await core.conversation("attachments", {
        turnId: turn.id,
        index: 0,
        offset: 1024 * 1024,
      });
      expect(page.name).toBe(attachments[0].name);
      expect(page.more).toBe(true);
      expect(
        page.data === text.subarray(partSize, 2 * partSize).toString("base64"),
      ).toBe(true);
    } finally {
      await core.stop();
    }
  },
  30000,
);

native(
  "small notes stay inline with staged images, even after an interrupted local copy",
  async () => {
    const { core, bind, send } = await fixture();
    try {
      await bind();
      const { chat } = await core.open();
      const operationId = crypto.randomUUID();
      const attachments = [];
      for (const [index, bytes] of [
        Buffer.from("Notes"),
        Buffer.from("89504e470d0a1a0a", "hex"),
      ].entries()) {
        const name = index === 0 ? "notes.txt" : "cover.png";
        const mime = index === 0 ? "text/plain" : "image/png";
        const { uploadId } = await core.conversation("stageAttachment", {
          chatId: chat.id,
          operationId,
          index,
          name,
          mime,
          size: bytes.length,
          offset: 0,
          data: bytes.toString("base64"),
        });
        attachments.push({ name, mime, uploadId });
      }
      const partial = join(
        core.profile,
        "attachment-cache",
        attachments[1].uploadId + ".png",
      );
      await Bun.write(partial, new Uint8Array([0x89, 0x50]));
      await chmod(partial, 0o400);
      const turn = await send(chat.id, "mixed check", {
        operationId,
        attachments,
      });
      await core.waitFor(turn.id, "completed");
      expect(Bun.file(partial).size).toBe(2);
    } finally {
      await core.stop();
    }
  },
  15000,
);
