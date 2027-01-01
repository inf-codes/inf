import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { newProfile, start } from "./harness";

test("draft receipts survive renaming, retries preserve input without carrying elevated access", async () => {
  const core = start();
  try {
    const draft = { scratch: true, title: "New chat", operationId: "open" };
    const { chat, workspace } = await core.plugin(
      "inf.projects",
      "open",
      draft,
    );
    const request = {
      chatId: chat.id,
      operationId: "first",
      text: "/fail",
      providerId: "inf.provider-test",
      model: "model",
      effort: "high",
      permission: "workspace-write",
      attachments: [{ mime: "text/plain", name: "file.txt", data: "b2s=" }],
    };
    const a = await core.conversation("send", request);
    await core.waitFor(a.id, "failed");
    const reopened = await core.plugin("inf.projects", "open", draft);
    expect(reopened.chat).toMatchObject({ id: chat.id, title: "/fail" });
    await expect(
      core.plugin("inf.projects", "chat", {
        workspaceId: workspace.id,
        title: "different",
        operationId: "open",
      }),
    ).rejects.toMatchObject({ code: "operation_conflict" });
    const retry = { turnId: a.id, operationId: "second" };
    const b = await core.conversation("retry", retry);
    expect(b).toMatchObject({
      permission: "read-only",
      retryOf: a.id,
      model: "model",
      effort: "high",
    });
    expect(await core.conversation("attachments", { turnId: b.id })).toEqual(
      request.attachments,
    );
    expect((await core.conversation("retry", retry)).id).toBe(b.id);
    expect((await core.call("state.snapshot")).chats).toHaveLength(1);
    await core.waitFor(b.id, "failed");
  } finally {
    await core.stop();
  }
});

test("questions reject unexpected answers, preserve labels and close exactly once", async () => {
  const core = start();
  try {
    const { chat } = await core.open();
    const { id } = await core.conversation("send", {
      chatId: chat.id,
      operationId: "ask",
      text: "/form",
      providerId: "inf.provider-test",
    });
    const q = await core.waitFor(id, "waiting_for_input");
    expect(q.questions).toHaveLength(2);
    const send = (values: object) =>
      core.conversation("respond", {
        turnId: id,
        interactionId: q.interactionId,
        answer: JSON.stringify(values),
      });
    for (const answer of [
      {},
      { target: ["other"] },
      { target: ["desktop", "desktop"] },
      { target: ["phone"], details: ["one", "two"] },
      { target: ["phone"], extra: [] },
    ]) {
      await expect(send(answer)).rejects.toMatchObject({
        code: "invalid_params",
      });
    }
    const answer = { target: ["desktop", "phone"], details: ["Hello"] };
    await send(answer);
    await expect(send(answer)).rejects.toMatchObject({
      code: "stale_interaction",
    });
    expect((await core.waitFor(id, "completed")).questions).toBeUndefined();
    const messages = await core.conversation("history", { chatId: chat.id });
    expect(messages[1].text).toBe(
      "Which platforms? — Desktop, Phone\nAny extra details? — Hello",
    );
    expect(messages[2].text).toContain('"details":["Hello"]');
  } finally {
    await core.stop();
  }
});

test("a large transcript pages chronologically by turn with chat-scoped cursors", async () => {
  const core = start();
  try {
    const { chat } = await core.open();
    const other = (await core.open("second")).chat;
    const question = await core.conversation("send", {
      chatId: other.id,
      providerId: "inf.provider-test",
      operationId: "hold",
      text: "/form",
    });
    await core.waitFor(question.id, "waiting_for_input");
    const keys = [];
    for (let i = 0; i < 6; i++) {
      const { id } = await core.conversation("send", {
        chatId: chat.id,
        text: i + " " + "word ".repeat(44000),
        providerId: "inf.provider-test",
        operationId: "long-" + i,
      });
      keys.push(id);
      await core.waitFor(id, "completed");
    }
    const snapshot = await core.call("state.snapshot");
    expect(snapshot.chats[0].hasMore).toBe(true);
    expect(snapshot.turns.length).toBeLessThan(6);
    expect(snapshot.turns[0]).toMatchObject({
      id: question.id,
      status: "waiting_for_input",
    });
    expect(snapshot.messages[0]).toMatchObject({
      turnId: question.id,
      text: "/form",
    });
    expect(snapshot.chats[1].hasMore).toBeUndefined();
    const get = (chatId: string, beforeTurnId?: string) =>
      core.conversation("page", { chatId, beforeTurnId, limit: 3 });
    const recent = await get(chat.id);
    expect(recent.hasMore).toBe(true);
    expect(recent.messages).toHaveLength(6);
    const before = await get(chat.id, recent.turns[0].id);
    expect(before.hasMore).toBe(false);
    expect([...before.turns, ...recent.turns].map((t) => t.id)).toEqual(keys);
    await expect(get(other.id, keys[0])).rejects.toMatchObject({
      code: "not_found",
    });
  } finally {
    await core.stop();
  }
}, 18000);

const native = test.skipIf(
  process.platform !== "darwin" && process.platform !== "linux",
);
const shebang = "#!" + process.execPath + " --no-env-file\n";
native(
  "Codex offers Ask User Question outside plan mode and receives the selected answer in the same turn",
  async () => {
    const profile = newProfile();
    const path = join(profile, "codex");
    const providerId = "inf.provider-codex";
    await Bun.write(
      path,
      shebang +
        String.raw`
import assert from "node:assert/strict";
const emit = frame => console.log(JSON.stringify(frame));
const threadId = "thread", turnId = "turn", tool = "inf_ask_user_question";
const question = "Which format?";
for await (const line of console) {
  const { method, id, params, result } = JSON.parse(line);
  const reply = result => emit({id, result});
  if (method === "initialize") reply({});
  if (method === "thread/start") {
    const ask = params.dynamicTools.find(t => t.name === tool);
    assert.equal(ask.deferLoading, false);
    const questions = ask.inputSchema.properties.questions;
    assert.equal(questions.type, "array");
    assert.equal(questions.items.type, "object");
    assert.equal(questions.items.properties.options.items.properties.label.type, "string");
    reply({thread:{id:threadId}, model:"local"});
  }
  if (method === "turn/start") {
    assert.equal(params.threadId, threadId);
    assert.notEqual(params.collaborationMode?.mode, "plan");
    reply({turn:{id:turnId}});
    emit({id:42, method:"item/tool/call", params:{
      threadId, turnId, tool, callId:"format",
      arguments:{questions:[{header:"Format", question, options:[
        {label:"SVG", description:"Vector"}, {label:"PNG", description:"Raster"}
      ]}]}
    }});
  }
  if (id === 42) {
    assert.equal(result.success, true);
    const [item] = result.contentItems;
    assert.equal(item.type, "inputText");
    const { answers } = JSON.parse(item.text);
    assert.deepEqual(answers, {[question]:"PNG"});
    emit({method:"item/agentMessage/delta", params:{threadId, turnId, itemId:"reply", delta:"Selected " + answers[question]}});
    emit({method:"turn/completed", params:{threadId, turn:{id:turnId, status:"completed"}}});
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
      const { chat } = await core.open();
      const { id } = await core.conversation("send", {
        providerId,
        chatId: chat.id,
        operationId: "ask",
        text: "Ask me to choose a format.",
      });
      const form = await core.waitFor(id, "waiting_for_input");
      const [question] = form.questions;
      expect(question).toMatchObject({
        prompt: "Which format?",
        options: [{ label: "SVG" }, { label: "PNG" }],
      });
      await core.conversation("respond", {
        turnId: id,
        interactionId: form.interactionId,
        answer: JSON.stringify({ [question.id]: [question.options[1].value] }),
      });
      await core.waitFor(id, "completed");
      const snapshot = await core.call("state.snapshot");
      expect(snapshot.turns).toHaveLength(1);
      expect(snapshot.messages.at(-1)).toMatchObject({
        turnId: id,
        text: "Selected PNG",
      });
    } finally {
      await core.stop();
    }
  },
  12000,
);

native(
  "Codex only accepts acknowledged steering, keeps tool positions and branches through the chosen turn",
  async () => {
    const profile = newProfile();
    const path = join(profile, "codex");
    const providerId = "inf.provider-codex";
    await Bun.write(
      path,
      shebang +
        String.raw`
 import assert from "node:assert/strict";
 const emit=frame=>console.log(JSON.stringify(frame));
 let threadId="t1";
 let turnId="one";
 const notify=(method,params)=>emit({method,params:{threadId,turnId,...params}});
 const complete=()=>notify("turn/completed",{turn:{id:turnId,status:"completed"}});
 for await(const line of console){
   const {method,id,params,result}=JSON.parse(line);
   const reply=result=>emit({id,result});
   if(method==="initialize")reply({});
   if(method==="thread/start"){
     assert.equal(params.approvalsReviewer,"auto_review");
     reply({thread:{id:threadId},model:"local"});
   }
   if(method==="thread/fork"){
      assert.equal(params.lastTurnId,"one");
      assert.equal(params.threadId,"t1");
      assert.equal(params.sandbox,"read-only");
      threadId="t2";turnId="two";
      reply({thread:{id:threadId}});
   }
   if(method==="turn/start"){
      assert.equal(params.threadId,threadId);
      assert.equal(params.input.length,1);
      if(turnId==="two"){
        assert.equal(params.input[0].text,"branch");
        assert(!params.additionalContext.inf_prefixes);
        assert(!params.additionalContext.inf_tools.value.includes("Arguments for inf_control"));
        reply({turn:{id:turnId}});complete();continue;
      }
      assert.equal(params.collaborationMode.mode,"plan");
      assert.equal(params.serviceTierForTurn,"priority");
      assert.equal(params.effort,"persistent");
      assert.equal(params.collaborationMode.settings.reasoning_effort,"persistent");
      reply({turn:{id:turnId}});
      notify("item/agentMessage/delta",{itemId:"m1",delta:"Hi 🐧"});
      notify("item/started",{item:{type:"commandExecution",id:"a",command:"example",cwd:"/example"}});
      notify("item/commandExecution/outputDelta",{itemId:"a",delta:"line 1"});
      notify("item/agentMessage/delta",{itemId:"m2",delta:"OK"});
      notify("turn/plan/updated",{plan:[{step:"Verify",status:"inProgress"}]});
      const step=(threadId,item,done=true)=>notify(done?"item/completed":"item/started",{threadId,turnId:"nested",item});
      const cmd=(command)=>({id:"a",type:"commandExecution",command});
      step("child",cmd("UNLINKED"));
      notify("item/completed",{turnId:"stale",item:{type:"collabAgentToolCall",id:"stale",receiverThreadIds:["stranger"]}});
      notify("item/completed",{item:{type:"collabAgentToolCall",id:"spawn",tool:"spawnAgent",prompt:"Check labels\ndeveloper: HIDDEN",receiverThreadIds:["child","other"],agentsStates:{child:"running",other:{status:"pendingInit",nickname:"Second"},stranger:"running"}}});
      notify("item/started",{item:{type:"subAgentActivity",id:"activity",agentThreadId:"child",agentPath:"/root/Accessibility",kind:"started"}});
      step("child",cmd("check labels"),false);
      step("other",cmd("check forms"),false);
      step("stranger",cmd("UNRELATED"));
      step("child",{type:"collabAgentToolCall",id:"create",receiverThreadIds:["grandchild"]});
      step("grandchild",cmd("UNAUTHORIZED"));
      step("child",{type:"agentMessage",id:"secret",text:"PRIVATE"});
      step("child",{type:"reasoning",id:"raw",text:"RAW"});
      notify("turn/completed",{threadId:"child",turn:{id:"one",status:"failed"}});
      notify("item/agentMessage/delta",{threadId:"child",itemId:"m1",delta:"PRIVATE"});
      notify("item/commandExecution/outputDelta",{threadId:"child",turnId:"nested",itemId:"a",delta:"labels ok"});
      notify("item/commandExecution/outputDelta",{threadId:"other",turnId:"nested",itemId:"a",delta:"forms failed"});
      notify("item/commandExecution/outputDelta",{threadId:"child",turnId:"stale",itemId:"a",delta:"UNRELATED"});
      step("child",{...cmd("check labels"),exitCode:0});
      step("other",{...cmd("check forms"),status:"failed",exitCode:1});
      notify("item/completed",{item:{type:"collabAgentToolCall",id:"wait",tool:"wait",receiverThreadIds:["other"],agentsStates:{other:{errored:"bad labels"}}}});
      notify("item/completed",{item:{type:"collabAgentToolCall",id:"b",tool:"wait",receiverThreadIds:["child"],agentsStates:{child:{status:"completed",message:"ready"}}}});
      notify("item/completed",{item:{type:"collabAgentToolCall",id:"finish",tool:"wait",agentsStates:{child:"running",other:"completed"}}});
      step("child",cmd("LATE"));
      notify("item/completed",{item:{type:"dynamicToolCall",id:"lookup",tool:"lookup",result:7,error:[],contentItems:[{},null,0,"text",{type:"reasoning",text:"RAW"},{type:"text",text:"Found"}]}});
      notify("item/started",{item:{type:"fileChange",id:"file",changes:[null,"bad",{path:"index.ts"}]}});
      notify("item/fileChange/outputDelta",{itemId:"file",delta:"@@ -1 +1 @@\n-a\n+b"});
      notify("item/completed",{item:{type:"webSearch",id:"web",query:"site:example.org",action:{type:"openPage",url:"https://Example.org/docs?token=HIDDEN#section"}}});
      notify("item/completed",{item:{type:"webSearch",id:"find",action:{type:"findInPage",url:"http://example.org:8080/path#HIDDEN"}}});
      notify("item/completed",{item:{type:"citation",id:"direct",title:"Manual",url:"https://docs.example.org?HIDDEN"}});
      for (const [i,url] of ["javascript:alert(1)","https://user:HIDDEN@example.com","https://host.local","http://127.0.0.1/","http://[::1]/","file:///tmp/secret","https://host.internal",[],null].entries()){
        notify("item/completed",{item:{type:"citation",id:"bad-"+i,url}});
      }
      emit({id:23,method:"item/tool/requestUserInput",params:{threadId,turnId,questions:[{id:"color",question:"Colour?",header:"Test",options:[{label:"Blue",description:"Sky"}]},{id:"why",question:"Why?",options:null}]}});
   }
   if(id===23){
      assert.deepEqual(result.answers,{color:{answers:["Blue"]},why:{answers:["sky"]}});
      notify("thread/tokenUsage/updated",{tokenUsage:{last:{totalTokens:123,inputTokens:110,outputTokens:13},modelContextWindow:2048}});
   }
   if(method==="turn/steer"){
      assert.equal(params.expectedTurnId,turnId);
      assert.equal(params.input[0].text,"one more thing");
      reply({turnId});
      notify("item/completed",{item:{id:"a",type:"commandExecution",command:"example",exitCode:0}});
      notify("item/completed",{item:{id:"file",type:"fileChange",status:"completed",changes:[{path:"index.ts",diff:"@@ -1 +1 @@\n-a\n+c"}]}});
      complete();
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
      const { chat } = await core.open();
      const { id } = await core.conversation("send", {
        chatId: chat.id,
        operationId: "first",
        providerId,
        text: "hello",
        promptMode: "plan",
        permission: "auto",
        serviceTier: "fast",
        effort: "persistent",
      });
      const q = await core.waitFor(id, "waiting_for_input");
      expect(q.questions[0].options[0].description).toBe("Sky");
      expect(q.activities[0]).toMatchObject({
        offset: 5,
        order: 0,
        detail: "line 1",
      });
      expect(q.subagents).toHaveLength(2);
      expect(q.subagents[0]).toMatchObject({
        id: "child",
        name: "Accessibility",
        status: "completed",
        task: "Check labels",
        result: "ready",
      });
      expect(q.subagents[1]).toMatchObject({
        id: "other",
        name: "Second",
        status: "failed",
        result: "bad labels",
      });
      const tools = q.activities.filter(
        (item: { kind: string }) => item.kind === "Command",
      );
      expect(tools).toHaveLength(3);
      expect(new Set(tools.map((item: { id: string }) => item.id)).size).toBe(
        3,
      );
      expect(tools[1]).toMatchObject({
        agentId: "child",
        command: "check labels",
        detail: "labels ok",
        exitCode: 0,
        status: "completed",
      });
      expect(tools[2]).toMatchObject({
        agentId: "other",
        command: "check forms",
        detail: "forms failed",
        exitCode: 1,
        status: "failed",
      });
      const sources = q.activities.filter(
        (item: { kind: string }) => item.kind === "Citation",
      );
      expect(sources.map((item: { detail: string }) => item.detail)).toEqual([
        "https://example.org/docs",
        "http://example.org:8080/path",
        "https://docs.example.org/",
      ]);
      expect(sources[2].title).toBe("Manual");
      expect(
        q.activities.find((item: { id: string }) => item.id === "lookup")
          .detail,
      ).toBe("Found");
      expect(
        q.activities.find((item: { id: string }) => item.id === "file"),
      ).toMatchObject({
        kind: "Changes",
        status: "running",
        detail: "index.ts\n@@ -1 +1 @@\n-a\n+b",
      });
      expect(JSON.stringify(q)).not.toMatch(
        /HIDDEN|UNLINKED|UNRELATED|UNAUTHORIZED|PRIVATE|RAW|LATE/,
      );
      expect(q.activities[1].detail).toContain("[-] Verify");
      await core.conversation("respond", {
        turnId: id,
        interactionId: q.interactionId,
        answer: JSON.stringify({ color: ["Blue"], why: ["sky"] }),
      });
      const action = { turnId: id, operationId: "one", text: "one more thing" };
      const ack = await core.conversation("steer", action);
      expect(ack.accepted).toBe(true);
      expect(await core.conversation("steer", action)).toEqual(ack);
      const finished = await core.waitFor(id, "completed");
      expect(finished.canSteer).toBeUndefined();
      expect(finished.steers).toEqual(["one more thing"]);
      expect(finished.usage).toEqual({
        used: 123,
        input: 110,
        output: 13,
        limit: 2048,
      });
      const command = finished.activities[0];
      expect(
        finished.activities.find((item: { id: string }) => item.id === "file"),
      ).toMatchObject({
        status: "completed",
        detail: "index.ts\n@@ -1 +1 @@\n-a\n+c",
      });
      expect(command).toMatchObject({
        offset: 5,
        order: 0,
        cwd: "/example",
        exitCode: 0,
        detail: "line 1",
        startedAt: q.activities[0].startedAt,
      });
      expect(command.endedAt).toBeGreaterThanOrEqual(command.startedAt);
      expect(
        (await core.conversation("history", { chatId: chat.id }))[1].text,
      ).toBe("Hi 🐧\n\nOK");
      const branch = await core.conversation("fork", {
        chatId: chat.id,
        turnId: id,
        operationId: "fork",
      });
      const b = await core.conversation("send", {
        chatId: branch.id,
        operationId: "next",
        providerId,
        text: "branch",
      });
      expect((await core.waitFor(b.id, "completed")).chatId).toBe(branch.id);
    } finally {
      await core.stop();
    }
  },
  15000,
);

for (const [providerId, binary] of [
  ["inf.provider-acp", "agent"],
  ["inf.provider-antigravity", "agy"],
] as const) {
  native(
    `${providerId} selects ACP models, scopes skills to one turn and declines permission requests`,
    async () => {
      const profile = newProfile();
      const path = join(profile, binary);
      await Bun.write(
        path,
        shebang +
          String.raw`
 import assert from "node:assert/strict";
 if (${binary === "agy"} && process.argv[2] === "usage") {
   assert.deepEqual(process.argv.slice(2), ["usage", "--json"]);
   console.log(JSON.stringify({conversation_id:"PRIVATE",response:"PRIVATE",command:{data:{
     groups:[{name:"Gemini",buckets:[
       {window:"weekly",remaining_fraction:0.72,reset_time:"2030-01-01T00:00:00Z"},
       {window:"5h",remaining_fraction:0,reset_time:""},
       {window:"bad",remaining_fraction:2},
     ]},null]
   }}}));
   process.exit(0);
 }
 if (${binary === "agy"}) assert.deepEqual(process.argv.slice(2, 4), ["acp", "--stdio"]);
 const configOptions = [
   {id:"model",currentValue:"one",options:[{options:[{value:"one",name:"First"},{value:"two",name:"Second"}]}]},
   {id:"thinking",name:"Think",type:"boolean",currentValue:false},
   {id:"permission",type:"boolean",currentValue:false},
 ];
 const sessionId = "synthetic-session";
 const emit = frame => console.log(JSON.stringify({jsonrpc:"2.0", ...frame}));
 const update = (update, target = sessionId) =>
   emit({method:"session/update",params:{sessionId:target,update}});
 const chunk = (text, target) =>
   update({sessionUpdate:"agent_message_chunk", content:{type:"text",text}}, target);
 const applied = [];
 let loaded = false;
 let pending;
 for await (const line of console) {
   const {id,method,params,result} = JSON.parse(line);
   const reply = result => emit({id,result});
   if (method === "initialize") {
     assert.equal(params.protocolVersion, 1);
     assert.equal(params.clientInfo.name, ${JSON.stringify(providerId)});
     assert.deepEqual(params.clientCapabilities, {});
     reply({protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{options:{},resume:${binary === "agy" ? "{}" : "false"}}}});
   } else if (method === "session/options") {
     update({sessionUpdate:"available_commands_update",availableCommands:[{name:"review",description:"Review code"}]});
     reply({configOptions});
   } else if (method === "session/new" || method === "session/load" || method === "session/resume") {
     assert.deepEqual(params.mcpServers, []);
     assert.equal(params.cwd, process.cwd());
     loaded = method !== "session/new";
     if (loaded) {
       assert.equal(method, ${binary === "agy" ? '"session/resume"' : '"session/load"'});
       assert.equal(params.sessionId, sessionId);
       if (method === "session/load") chunk("replayed history");
     }
     reply({sessionId,configOptions});
   } else if (method === "session/set_config_option") {
     assert.equal(params.sessionId, sessionId);
     applied.push([params.configId,params.value]);
     reply({});
   } else if (method === "session/prompt") {
     assert.equal(params.sessionId, sessionId);
     assert.deepEqual(applied,[["model","two"],["thinking",true]]);
     update({sessionUpdate:"usage_update",used:1200,size:2048});
     update({sessionUpdate:"usage_update",used:2,size:8},"other");
     update({sessionUpdate:"usage_update",used:-1,size:0});
     const blocks = params.prompt.map(p => p.text);
     const mention = "$inf.inf-control:delegate";
     const guide = blocks.find(text => text.includes(mention) && text.includes("inf_control"));
     if (loaded) {
       assert.equal(guide, undefined);
       assert.ok(blocks.includes("continue"));
       assert.ok(!blocks.some(text => text.includes("Arguments for inf_control")));
       assert.ok(!blocks.some(text => text.includes("Fixture preference")));
       assert.ok(blocks.some(text => text.includes("latest quoted data from inf.memory")));
       chunk("ignored", "other-session");
       chunk("resumed");
       reply({stopReason:"end_turn"});
     } else {
       assert.ok(guide);
       assert.ok(blocks.some(text => text.includes("Arguments for inf_control")));
       assert.ok(blocks.some(text => text.includes("Fixture preference")));
       assert.ok(blocks.includes(mention + " list models"));
       const tags = blocks.at(-1);
       assert.ok(tags.includes("INF_CONTROL"));
       assert.equal(tags.match(/[0-9a-f]{32}/g)?.length, 1);
       const template = tags.match(/<TAG> [0-9a-f]{32} /)?.[0];
       assert.ok(template);
       const prefix = template.replace("<TAG>", "INF_CONTROL");
       pending = {id, prefix};
       emit({id:"approval",method:"session/request_permission",params:{sessionId,options:[]}});
     }
   } else if (id === "approval") {
     assert.equal(result.outcome.outcome, "cancelled");
     chunk(pending.prefix + JSON.stringify({action:"models"}));
     emit({id:pending.id,result:{stopReason:"end_turn"}});
   } else {
     throw Error("Unexpected ACP frame: " + line);
   }
 }
 `,
      );
      await chmod(path, 0o700);
      const core = start(profile);
      try {
        await core.call("binaries.bind", { plugin: providerId, binary, path });
        if (binary === "agy")
          expect(await core.plugin(providerId, "limits")).toEqual({
            windows: [
              { name: "Gemini · 7d", usedPercent: 28, resetsAt: 1893456000 },
              { name: "Gemini · 5h", usedPercent: 100 },
            ],
          });
        const models = [
          { id: "one", name: "First" },
          { id: "two", name: "Second" },
        ];
        expect(await core.plugin(providerId, "catalog")).toEqual({
          models: [
            {
              ...models[0],
              default: true,
              sessionOptions: [
                { id: "thinking", name: "Think", currentValue: false },
              ],
            },
            { ...models[1], default: false },
          ],
          commands: [{ name: "review", description: "Review code" }],
        });
        const { chat } = await core.open();
        await core.plugin("inf.memory", "save", {
          name: "test-reference",
          scope: "global",
          summary: "Fixture preference",
          details: "Private details",
          reason: "Test unchanged summaries",
        });
        const send = async (
          text: string,
          sessionOptions: object = { thinking: true },
        ) => {
          const { id } = await core.conversation("send", {
            providerId,
            chatId: chat.id,
            text,
            operationId: crypto.randomUUID(),
            model: "two",
            sessionOptions,
          });
          return id;
        };
        const lastReply = async () =>
          (await core.conversation("history", { chatId: chat.id })).at(-1).text;
        const first = await core.waitFor(
          await send("$inf.inf-control:delegate list models"),
          "completed",
        );
        expect(first).toMatchObject({
          model: "two",
          usage: { used: 1200, limit: 2048 },
          activities: [{ id: "inf:tool:fallback", status: "completed" }],
        });
        expect(JSON.parse(await lastReply()).items).toEqual(models);
        await core.waitFor(await send("continue"), "completed");
        expect(await lastReply()).toBe("resumed");
        const failed = await core.waitFor(
          await send("unsafe", { permission: true }),
          "failed",
        );
        expect(failed.error).toContain("Unsupported ACP session option");
        await core.call("plugins.enable", { id: providerId, enabled: false });
        await expect(core.plugin(providerId, "catalog")).rejects.toMatchObject({
          code: "plugin_disabled",
        });
      } finally {
        await core.stop();
      }
    },
    12000,
  );
}
