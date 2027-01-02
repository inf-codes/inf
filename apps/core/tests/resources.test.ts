import { expect, test } from "bun:test";
import { chmod, copyFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { buildPlugin } from "../../../packages/plugin-sdk/build";
import { catalog, executable, newProfile, root, start } from "./harness";
import { stagePair } from "./staged-files";

const native = test.skipIf(
  process.platform !== "darwin" && process.platform !== "linux",
);
const shebang = `#!${process.execPath} --no-env-file\n`;

async function ownerGrant(profile: string, grants: object[]) {
  const file = join(profile, "trusted-binaries.json");
  await Bun.write(file, JSON.stringify(grants));
  await chmod(file, 0o600);
}

async function packageCatalog(directory: string) {
  await buildPlugin(directory);
  const manifest = await Bun.file(join(directory, "dist/plugin.json")).json();
  const source = await Bun.file(join(directory, "dist/server.js")).text();
  const existing = await Bun.file(catalog).json();
  const entries = existing.filter(
    (p: { manifest: { id: string } }) => p.manifest.id !== manifest.id,
  );
  const file = join(directory, "entries.json");
  await Bun.write(file, JSON.stringify([...entries, { manifest, source }]));
  return { file, manifest };
}

native(
  "packaged handlers get a host-supplied identity and a revision-checked binding only on authorized calls",
  async () => {
    const directory = await realpath(newProfile());
    const binary = join(directory, "inf-core");
    const worker = join(directory, "inf-voice");
    const plugin = "demo.reader";
    const other = "demo.caller";
    const binding = { set: "demo", key: "key" };
    const value = JSON.stringify({ token: crypto.randomUUID() });
    await copyFile(executable, binary);
    await Bun.write(
      join(directory, "plugin.json"),
      JSON.stringify({
        id: plugin,
        version: "1.0.0",
        entries: { server: "server.ts" },
        methods: ["read", "nested"],
        permissions: ["companion.request", "secrets.use:demo/key"],
      }),
    );
    await Bun.write(
      join(directory, "server.ts"),
      `
      import {definePlugin, requestCompanion} from "@inf.codes/plugin-sdk/server";
      export default definePlugin(ctx=>{
        ctx.rpc.handle("read", requestCompanion);
        ctx.rpc.handle("nested",params=>ctx.rpc.call({plugin:"demo.reader",method:"read",params}));
      });
    `,
    );
    const { file, manifest } = await packageCatalog(directory);
    const entries = await Bun.file(file).json();
    entries.push({
      ...entries.at(-1),
      manifest: {
        ...manifest,
        id: other,
        permissions: ["rpc:demo.reader/read"],
      },
    });
    await Bun.write(file, JSON.stringify(entries));
    await Bun.write(
      worker,
      shebang +
        `
      const { plugin, method, turnId, input, secret } = await Bun.stdin.json();
      if (process.argv[2] !== "plugin" || Bun.env.UNRELATED) process.exit(1);
      if (input.echo) console.log(JSON.stringify({ value: secret.value }));
      else if (input.invalid) console.log("{}\\n{}");
      else console.log(JSON.stringify({ plugin, method, turnId, configured: !!secret?.value }));
    `,
    );
    await chmod(worker, 0o700);
    const core = start(
      newProfile(),
      file,
      { HOME: directory, UNRELATED: "private" },
      binary,
    );
    const read = (params: object) => core.plugin(plugin, "read", params);
    const secret = { ...binding, revision: 1 };
    try {
      expect(
        await read({
          input: { plugin: other, method: "fake", turnId: "fake" },
        }),
      ).toEqual({
        plugin,
        method: "read",
        turnId: null,
        configured: false,
      });
      expect(
        await read({ input: {}, secret: { ...binding, revision: 0 } }),
      ).toMatchObject({ configured: false });
      await core.call("secrets.set", {
        ...binding,
        expectedRevision: 0,
        value,
      });
      expect(await read({ input: {}, secret })).toMatchObject({
        configured: true,
      });
      const denied = { code: "permission_denied" };
      for (const change of [
        { plugin: other },
        { path: worker },
        { turnId: "fake" },
        { input: [] },
        { secret: { ...secret, key: "undeclared" } },
        { secret: { ...secret, value } },
      ])
        await expect(read({ input: {}, ...change })).rejects.toMatchObject(
          denied,
        );
      for (const method of ["read", "nested"]) {
        await expect(
          core.plugin(other, method, { input: {} }),
        ).rejects.toMatchObject(denied);
      }
      for (const input of [{ echo: true }, { invalid: true }]) {
        await expect(read({ input, secret })).rejects.toMatchObject({
          code: "companion_response",
          message: "Invalid companion response",
        });
      }
      await core.call("secrets.remove", { ...binding, expectedRevision: 1 });
      await expect(read({ input: {}, secret })).rejects.toMatchObject({
        code: "revision_conflict",
      });
      await expect(
        read({ input: {}, secret: { ...binding, revision: 2 } }),
      ).rejects.toMatchObject({ code: "secret_missing" });
    } finally {
      await core.stop();
    }
  },
  15000,
);

native(
  "bundled binaries require exact owner trust and never return injected credentials",
  async () => {
    const directory = await realpath(newProfile());
    const profile = newProfile();
    const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
    const target = `${arch}-${process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`;
    const plugin = "demo.native";
    const binding = { set: "ci", key: "token" };
    const secret = binding;
    const value = `synthetic-${crypto.randomUUID()}`;
    const operations = {
      check: { args: ["check"], secretEnv: { CI_TOKEN: binding } },
      version: { args: ["version"] },
      hang: { args: ["hang"], timeoutMs: 75 },
    };
    await Bun.write(
      join(directory, "plugin.json"),
      JSON.stringify({
        id: plugin,
        version: "0.1.0",
        entries: { server: "server.ts" },
        methods: ["status", "run"],
        permissions: [
          "secrets.use:ci/token",
          ...Object.keys(operations).map(
            (name) => `process.run:helper/${name}`,
          ),
        ],
        binaries: {
          helper: {
            source: "bundled",
            targets: { [target]: "bin/helper" },
            operations,
          },
        },
      }),
    );
    await Bun.write(
      join(directory, "server.ts"),
      `
    import {definePlugin} from "@inf.codes/plugin-sdk/server";
    export default definePlugin(ctx=>{
      ctx.rpc.handle("status",input=>ctx.secrets.status(input));
      ctx.rpc.handle("run",input=>ctx.process.run(input));
    });
  `,
    );
    await Bun.write(
      join(directory, "bin/helper"),
      shebang +
        `
    if (process.argv[2]==="hang") await Bun.sleep(2000);
    if (process.argv[2]==="version") {
      console.log("v1");
    } else {
      console.error(process.env.CI_TOKEN);
      console.log(process.env.CI_TOKEN);
      process.exitCode = process.env.CI_TOKEN?.startsWith("synthetic-") ? 0 : 7;
    }
  `,
    );
    const { file, manifest } = await packageCatalog(directory);
    const second = "demo.second";
    const entries = await Bun.file(file).json();
    entries.push({ ...entries.at(-1), manifest: { ...manifest, id: second } });
    await Bun.write(file, JSON.stringify(entries));
    const grants = Object.entries(operations).map(([operation, policy]) => ({
      plugin,
      version: manifest.version,
      binary: "helper",
      operation,
      source: "bundled",
      path: join(directory, "dist"),
      sha256: manifest.binaries.helper.hashes[target],
      policy,
    }));
    const run = { binary: "helper", operation: "check" };
    const original = start(profile, file);
    try {
      await expect(original.plugin(plugin, "run", run)).rejects.toMatchObject({
        code: "binary_untrusted",
      });
      await ownerGrant(profile, [
        ...grants,
        ...grants.map((grant) => ({ ...grant, plugin: second })),
      ]);
      await expect(original.plugin(plugin, "run", run)).rejects.toMatchObject({
        code: "secret_missing",
      });
      await expect(
        original.plugin(plugin, "run", { ...run, args: ["unexpected"] }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      await expect(
        original.plugin(plugin, "status", { ...binding, key: "other" }),
      ).rejects.toMatchObject({ code: "permission_denied" });
      const metadata = await original.call("secrets.set", {
        ...secret,
        value,
        expectedRevision: 0,
      });
      expect(metadata).toEqual({ ...secret, configured: true, revision: 1 });
      expect(await original.plugin(plugin, "status", binding)).toEqual(
        metadata,
      );
      expect(await original.plugin(second, "status", binding)).toEqual(
        metadata,
      );
      expect(await original.plugin(second, "run", run)).toEqual({
        exitCode: 0,
        stdout: null,
      });
      expect(await original.call("secrets.list")).toEqual([metadata]);
      await expect(
        original.call("secrets.status", { ...secret, plugin: "other" }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      await expect(
        original.call("secrets.set", { ...secret, value, expectedRevision: 0 }),
      ).rejects.toMatchObject({ code: "revision_conflict" });
      expect(await original.plugin(plugin, "run", run)).toEqual({
        exitCode: 0,
        stdout: null,
      });
      expect(
        await original.plugin(plugin, "run", { ...run, operation: "version" }),
      ).toEqual({ exitCode: 0, stdout: "v1\n" });
      await expect(
        original.plugin(plugin, "run", { ...run, operation: "hang" }),
      ).rejects.toMatchObject({
        code: "process_timeout",
        message: expect.stringContaining("timeoutMs=75"),
      });
      expect(
        JSON.stringify(await original.call("state.snapshot")),
      ).not.toContain(value);
      expect(
        JSON.stringify(await original.call("events.list", { after: 0 })),
      ).not.toContain(value);
    } finally {
      await original.stop();
    }
    expect((await stat(join(profile, "secrets/master.key"))).mode & 0o777).toBe(
      0o600,
    );
    for (const name of ["secrets/vault.sqlite", "core.sqlite"]) {
      const bytes = await Bun.file(join(profile, name)).bytes();
      expect(Buffer.from(bytes).includes(value)).toBe(false);
    }
    const reopened = start(profile, file);
    try {
      expect(await reopened.plugin(plugin, "run", run)).toEqual({
        exitCode: 0,
        stdout: null,
      });
      expect(
        await reopened.call("secrets.remove", {
          ...secret,
          expectedRevision: 1,
        }),
      ).toMatchObject({ revision: 2, configured: false });
      expect(await reopened.call("secrets.list")).toEqual([]);
      await expect(reopened.plugin(plugin, "run", run)).rejects.toMatchObject({
        code: "secret_missing",
      });
      await Bun.write(
        join(directory, "dist/bin/helper"),
        `${shebang}console.log(42)`,
      );
      await chmod(join(directory, "dist/bin/helper"), 0o700);
      await expect(
        reopened.plugin(plugin, "run", { ...run, operation: "version" }),
      ).rejects.toMatchObject({ code: "binary_untrusted" });
    } finally {
      await reopened.stop();
    }
  },
);

// A synthetic stdio agent checks initialization, session restoration and request
// handling. It has no credentials, model or external service.
native(
  "ACP streams past five seconds, filters replay, cancels requests and stops the child",
  async () => {
    const directory = await realpath(newProfile());
    const profile = newProfile();
    for (const file of ["plugin.json", "server.ts"]) {
      await Bun.write(
        join(directory, file),
        Bun.file(join(root, "plugins/provider-acp", file)),
      );
    }
    const { file, manifest } = await packageCatalog(directory);
    const path = join(directory, "agent");
    const marker = join(directory, "cancelled");
    const script =
      shebang +
      `
    let loaded=false;
    let pending;
    const sessionId="mock-session";
    const emit=frame=>console.log(JSON.stringify({jsonrpc:"2.0",...frame}));
    function chunk(text){
      emit({method:"session/update",params:{sessionId,update:{
        sessionUpdate:"agent_message_chunk", content:{type:"text",text},
      }}});
    }
    for await(const line of console){
      const {id,method,params,result}=JSON.parse(line);
      if(method==="initialize"){
        if(params.protocolVersion!==1 || Object.keys(params.clientCapabilities).length) process.exit(2);
        emit({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
      }else if(method==="session/new" || method==="session/load"){
        if(params.cwd!==process.cwd() || params.mcpServers.length) process.exit(3);
        loaded=method==="session/load";
        if(loaded && params.sessionId!==sessionId) process.exit(4);
        if(loaded) chunk("must not replay");
        emit({id,result:loaded ? {} : {sessionId}});
      }else if(method==="session/prompt"){
        if(params.sessionId!==sessionId) process.exit(5);
        const prompt=params.prompt[0].text;
        if(prompt==="cancel"){
          chunk("waiting");
          continue;
        }
        pending={id,prompt};
        emit({id:9,method:"session/request_permission",params:{sessionId,options:[]}});
      }else if(id===9){
        if(result?.outcome?.outcome!=="cancelled") process.exit(6);
        chunk(loaded?"restored ":"new ");
        if(pending.prompt==="slow") await Bun.sleep(5100);
        chunk(pending.prompt);
        emit({id:pending.id,result:{stopReason:"end_turn"}});
      }else if(method==="session/cancel"){
        await Bun.write(${JSON.stringify(marker)},params.sessionId);
        break;
      }
    }
  `;
    await Bun.write(path, script);
    await chmod(path, 0o700);
    const grant = {
      plugin: manifest.id,
      version: manifest.version,
      binary: "agent",
      operation: "session",
      source: "installed",
      path,
      sha256: new Bun.CryptoHasher("sha256").update(script).digest("hex"),
      policy: manifest.binaries.agent.operations.session,
    };
    const core = start(profile, file);
    try {
      const { chat } = await core.open();
      const send = (text: string) =>
        core.conversation("send", {
          chatId: chat.id,
          providerId: manifest.id,
          text,
          operationId: crypto.randomUUID(),
        });
      const history = () => core.conversation("history", { chatId: chat.id });
      await ownerGrant(profile, [{ ...grant, sha256: "0".repeat(64) }]);
      const denied = await send("blocked");
      expect((await core.waitFor(denied.id, "failed")).error).toContain(
        "binary_untrusted",
      );
      await ownerGrant(profile, [grant]);
      const first = await send("hello");
      await core.waitFor(first.id, "completed");
      expect((await history()).at(-1).text).toBe("new hello");
      const second = await send("slow");
      await Bun.sleep(5200);
      await core.waitFor(second.id, "completed");
      expect((await history()).at(-1).text).toBe("restored slow");
      const suspended = await send("cancel");
      for (
        let i = 0;
        i < 60 && (await history()).at(-1)?.text !== "waiting";
        i++
      )
        await Bun.sleep(25);
      expect((await history()).at(-1).text).toBe("waiting");
      await core.call("turns.cancel", { turnId: suspended.id });
      for (let i = 0; i < 60 && !(await Bun.file(marker).exists()); i++)
        await Bun.sleep(25);
      expect(await Bun.file(marker).text()).toBe("mock-session");
      expect((await core.waitFor(suspended.id, "cancelled")).status).toBe(
        "cancelled",
      );
    } finally {
      await core.stop();
    }
  },
  15000,
);

async function copyAdapter(dir: string, provider: "codex" | "claude") {
  for (const file of [
    "plugin.json",
    "server.ts",
    ...(provider === "codex" ? ["assist.ts", "changes.ts"] : []),
  ]) {
    await Bun.write(
      join(dir, file),
      Bun.file(join(root, "plugins", `provider-${provider}`, file)),
    );
  }
  return packageCatalog(dir);
}

async function exerciseAdapter(provider: "codex" | "claude", source: string) {
  const dir = await realpath(newProfile());
  const profile = newProfile();
  const { manifest, file } = await copyAdapter(dir, provider);
  const executable = join(dir, provider);
  const script = `${shebang}${source}`;
  await Bun.write(executable, script);
  await chmod(executable, 0o700);
  const operation = provider === "codex" ? "session" : "prompt";
  await ownerGrant(profile, [
    {
      plugin: manifest.id,
      version: manifest.version,
      binary: provider,
      operation,
      source: "installed",
      path: executable,
      sha256: new Bun.CryptoHasher("sha256").update(script).digest("hex"),
      policy: manifest.binaries[provider].operations[operation],
    },
  ]);
  const core = start(profile, file);
  try {
    const { chat } = await core.open();
    if (provider === "codex") {
      // Session approval alone must never grant the separate settings check.
      await expect(core.plugin(manifest.id, "check")).rejects.toMatchObject({
        code: "binary_untrusted",
      });
    }
    const prompt = async (text: string) => {
      const turn = await core.conversation("send", {
        chatId: chat.id,
        providerId: manifest.id,
        text,
        operationId: crypto.randomUUID(),
      });
      return turn.id;
    };
    const first = "--model not-a-flag\nПривет!";
    for (const text of [first, "again"]) {
      if (provider === "codex" && text === "again")
        await core.plugin(manifest.id, "configure", {
          model: "fake-special",
          expectedRevision: 0,
        });
      await core.waitFor(await prompt(text), "completed");
      const history = await core.conversation("history", { chatId: chat.id });
      expect(history.at(-1)).toMatchObject({
        role: "assistant",
        text: `Answer: ${text}`,
      });
    }
    const error = (await core.waitFor(await prompt("error"), "failed")).error;
    expect(error).toContain(provider);
    expect(error).not.toContain("agent-private-details");
  } finally {
    await core.stop();
  }
}

native(
  "Codex negotiates stdio, resumes the same thread, declines approvals and filters unrelated deltas",
  async () => {
    await exerciseAdapter(
      "codex",
      `
    import assert from "node:assert/strict";
    assert.deepEqual(process.argv.slice(2),["app-server","--listen","stdio://"]);
    const frame=obj=>console.log(JSON.stringify(obj));
    let ready=false;
    let resumed=false;
    let text;
    const event={threadId:"thread",turnId:"turn",itemId:"item"};
    for await(const line of console){
      const {id,method,params,result}=JSON.parse(line);
      if(method==="initialize") frame({id,result:{userAgent:"fake"}});
      else if(method==="initialized") ready=true;
      else if(method==="thread/start" || method==="thread/resume") {
        assert(ready);
        resumed=method==="thread/resume";
        if(resumed) assert.equal(params.threadId,event.threadId);
        assert.equal(params.model,resumed?"fake-special":undefined);
        assert.equal(params.sandbox,"read-only");
        assert.equal(params.cwd,process.cwd());
        frame({id,result:{thread:{id:event.threadId}}});
      } else if (method==="turn/start") {
        assert.equal(params.threadId,event.threadId);
        assert.equal(params.model,resumed?"fake-special":undefined);
        assert.deepEqual(params.sandboxPolicy,{type:"readOnly",networkAccess:false});
        text=params.input[0].text;
        if(text==="error") {
          frame({id,error:{code:-1,message:"agent-private-details"}});
          continue;
        }
        assert.equal(resumed,text==="again");
        frame({method:"item/agentMessage/delta",params:{...event,delta:"Answer: "}});
        frame({id,result:{turn:{id:event.turnId}}});
        frame({method:"item/agentMessage/delta",params:{...event,turnId:"other",delta:"wrong turn"}});
        frame({id:42,method:"item/commandExecution/requestApproval",params:event});
      } else if(id===42){
        assert.equal(result.decision,"decline");
        frame({method:"item/agentMessage/delta",params:{...event,delta:text}});
        frame({method:"item/completed",params:{...event,item:{id:"item",type:"agentMessage",text:"Answer: "+text}}});
        frame({method:"turn/completed",params:{threadId:event.threadId,turn:{id:event.turnId,status:"completed"}}});
      }
    }
  `,
    );
  },
);

native(
  "Codex checks sign-in and visible models without opening a thread, and persists revision-checked preferences",
  async () => {
    const dir = await realpath(newProfile());
    const profile = await realpath(newProfile());
    const { manifest, file } = await copyAdapter(dir, "codex");
    const plugin = manifest.id;
    const path = join(dir, "fake-app-server");
    const script =
      shebang +
      `
      import assert from "node:assert/strict";
      assert.deepEqual(process.argv.slice(2),["app-server","--listen","stdio://"]);
      assert.equal(process.cwd(),${JSON.stringify(join(profile, "native", plugin))});
      const signedIn=!(await Bun.file("checked").exists());
      let step=0;
      for await(const line of console){
        const {id,method,params}=JSON.parse(line);
        const send=result=>console.log(JSON.stringify({id,result}));
        assert.equal(method,["initialize","initialized","account/read","model/list","model/list"][step++]);
        if(method==="initialize")send({userAgent:"fake"});
        if(method==="account/read"){
          assert.deepEqual(params,{refreshToken:false});
          send({account:signedIn?{type:"chatgpt",email:"private@example.invalid",planType:"private-plan",token:"private-token"}:null});
        }
        if(method==="model/list"){
          assert.equal(params.includeHidden,false);
          if(step===4){
            assert.equal(params.cursor,undefined);
            send({data:[{id:"internal",model:"fake-a",displayName:"Example A",isDefault:true,metadata:"private",
                supportedReasoningEfforts:["xhigh",{reasoningEffort:"max"},"ultra",{reasoningEffort:"persistent"},"max","invalid",null],
                serviceTiers:[{id:"priority",name:"Fast"},"fast",null,"other"]},
              {model:"hidden",hidden:true}],nextCursor:"next"});
          }else{
            assert.equal(params.cursor,"next");
            await Bun.write("checked","yes");
            send({data:[{id:"fake-b",additionalSpeedTiers:["fast","ultrafast"]},{model:"fake-a"}],nextCursor:null});
          }
        }
      }
    `;
    await Bun.write(path, script);
    await chmod(path, 0o700);
    await ownerGrant(profile, [
      {
        plugin,
        version: manifest.version,
        binary: "codex",
        operation: "check",
        source: "installed",
        path,
        sha256: new Bun.CryptoHasher("sha256").update(script).digest("hex"),
        policy: manifest.binaries.codex.operations.check,
      },
    ]);
    const models = [
      {
        id: "fake-a",
        name: "Example A",
        default: true,
        supportedEfforts: ["xhigh", "max", "ultra", "persistent"],
        plan: true,
        serviceTiers: ["default", "fast"],
      },
      {
        id: "fake-b",
        name: "fake-b",
        default: false,
        serviceTiers: ["default", "fast", "ultrafast"],
      },
    ];
    const core = start(profile, file);
    try {
      expect(await core.plugin(plugin, "check")).toEqual({
        connected: true,
        signedIn: true,
        authType: "chatgpt",
        models,
      });
      expect(await core.plugin(plugin, "check")).toEqual({
        connected: true,
        signedIn: false,
        models,
      });
      await expect(
        core.plugin(plugin, "check", { refreshToken: true }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      expect((await core.call("state.snapshot")).turns).toEqual([]);
      expect(
        JSON.stringify(await core.call("events.list", { after: 0 })),
      ).not.toContain("private");
      expect(await core.plugin(plugin, "preferences")).toEqual({
        model: "",
        revision: 0,
      });
      await expect(
        core.plugin(plugin, "configure", {
          model: "--model abc",
          expectedRevision: 0,
        }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      expect(
        await core.plugin(plugin, "configure", {
          model: "fake-b",
          expectedRevision: 0,
        }),
      ).toEqual({ model: "fake-b", revision: 1 });
      await expect(
        core.plugin(plugin, "configure", {
          model: "fake-a",
          expectedRevision: 0,
        }),
      ).rejects.toMatchObject({ code: "revision_conflict" });
    } finally {
      await core.stop();
    }
    const reopened = start(profile, file);
    try {
      expect(await reopened.plugin(plugin, "preferences")).toEqual({
        model: "fake-b",
        revision: 1,
      });
      expect(
        await reopened.plugin(plugin, "configure", {
          model: "",
          expectedRevision: 1,
        }),
      ).toEqual({ model: "", revision: 2 });
    } finally {
      await reopened.stop();
    }
  },
);

native(
  "Claude executes an isolated print request, reads one stdin frame and suppresses duplicate final text",
  async () => {
    await exerciseAdapter(
      "claude",
      `
    import assert from "node:assert/strict";
    const flags=process.argv.slice(2);
    const option=key=>flags[flags.indexOf(key)+1];
    assert(flags.includes("--print") && flags.includes("--strict-mcp-config") && flags.includes("--safe-mode"));
    assert.deepEqual(JSON.parse(option("--settings")).env, {
      API_TIMEOUT_MS:"0", API_FORCE_IDLE_TIMEOUT:"0", CLAUDE_ENABLE_STREAM_WATCHDOG:"0",
      CLAUDE_ENABLE_BYTE_WATCHDOG:"0", CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK:"1"
    });
    assert(!flags.includes("not-a-flag"));
    assert.equal(option("--tools"),"");
    assert.equal(option("--permission-mode"),"dontAsk");
    assert.equal(option("--permission-prompts"),"none");
    assert.equal(option("--input-format"),"stream-json");
    const {message}=JSON.parse(await Bun.stdin.text());
    assert.equal(message.role,"user");
    const text=message.content.find(block=>!block.cache_control).text;
    const emit=frame=>console.log(JSON.stringify(frame));
    if(text==="error"){
      emit({type:"result",subtype:"error_during_execution",is_error:true,result:"agent-private-details"});
    }else{
      if(text!=="again"){
        const delta=(type,text)=>emit({type:"stream_event",event:{type:"content_block_delta",delta:{type,text}}});
        delta("thinking_delta","not for the chat");
        delta("text_delta","Answer: ");
        delta("text_delta",text);
      }
      emit({type:"result",subtype:"success",is_error:false,result:"Answer: "+text});
    }
  `,
    );
  },
);

native(
  "the native adapter streams staged UTF-8 and base64 through one JSON frame",
  async () => {
    const dir = await realpath(newProfile());
    const { manifest, file } = await copyAdapter(dir, "claude");
    const path = join(dir, "claude");
    const script =
      shebang +
      `
      const {message}=JSON.parse(await Bun.stdin.text());
      const blocks=message.content.filter(b=>!b.cache_control);
      const hashes=[Buffer.from(blocks[0].text),Buffer.from(blocks[1].source.data,"base64")]
        .map(bytes=>new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
      console.log(JSON.stringify({type:"result",subtype:"success",is_error:false,result:hashes.join(",")}));
    `;
    await Bun.write(path, script);
    await chmod(path, 0o700);
    const core = start(newProfile(), file);
    try {
      await ownerGrant(core.profile, [
        {
          plugin: manifest.id,
          version: manifest.version,
          binary: "claude",
          operation: "prompt",
          source: "installed",
          path,
          sha256: new Bun.CryptoHasher("sha256").update(script).digest("hex"),
          policy: manifest.binaries.claude.operations.prompt,
        },
      ]);
      const { chat } = await core.open();
      const operationId = crypto.randomUUID();
      const { attachments, text, png } = await stagePair(
        core,
        chat.id,
        operationId,
      );
      const turn = await core.conversation("send", {
        chatId: chat.id,
        providerId: manifest.id,
        text: "verify",
        operationId,
        attachments,
      });
      await core.waitFor(turn.id, "completed");
      const history = await core.conversation("history", { chatId: chat.id });
      const expected = [
        Buffer.concat([Buffer.from(attachments[0].name + "\n"), text]),
        png,
      ];
      expect(history.at(-1).text).toBe(
        expected
          .map((bytes) =>
            new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
          )
          .join(","),
      );
    } finally {
      await core.stop();
    }
  },
  15000,
);

native(
  "Codex keeps live approvals on one connection and emits real tool, image and usage records",
  async () => {
    const profile = newProfile();
    const plugin = "inf.provider-codex";
    const core = start(profile);
    const path = join(profile, "codex");
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    await Bun.write(
      path,
      shebang +
        `
    import assert from "node:assert/strict";
    const emit=frame=>console.log(JSON.stringify(frame));
    const event={threadId:"thread",turnId:"turn"};
    for await(const line of console){
      const {id,method,params,result}=JSON.parse(line);
      const send=result=>emit({id,result});
      const notify=(method,extra)=>emit({method,params:{...event,...extra}});
      if(method==="initialize")send({userAgent:"fake"});
      if(method==="skills/list"){
        send({data:[{skills:[{name:"one",description:"A",enabled:true},{name:"hidden",enabled:false}]}]});
      }
      if(method==="thread/start"){
        assert.equal(params.sandbox,"workspace-write");
        send({thread:{id:"thread"},model:"selected"});
      }
      if(method==="turn/start"){
        assert.equal(params.model,"selected");
        assert.equal(params.effort,"medium");
        assert.equal(params.input[0].text,"sample.md\\nпривет");
        assert.equal(params.input[1].url,"data:image/png;base64,${png}");
        assert.equal(params.sandboxPolicy.type,"workspaceWrite");
        assert.equal(params.sandboxPolicy.networkAccess,false);
        send({turn:{id:"turn"}});
        notify("thread/tokenUsage/updated",{tokenUsage:{last:{totalTokens:350},modelContextWindow:2000}});
        notify("item/started",{item:{id:"tool",type:"commandExecution",command:"example"}});
        emit({id:42,method:"item/commandExecution/requestApproval",params:{...event,command:"example"}});
      }
      if(id===42){
        assert.equal(result.decision,"accept");
        notify("item/completed",{item:{id:"tool",type:"commandExecution",command:"example",aggregatedOutput:"hello",exitCode:0}});
        notify("item/completed",{item:{id:"generated",type:"imageGeneration",status:"completed",result:"${png}"}});
        notify("item/completed",{item:{id:"reply",type:"agentMessage",text:"finished"}});
        notify("turn/completed",{turn:{id:"turn",status:"completed"}});
      }
    }
  `,
    );
    await chmod(path, 0o700);
    try {
      await core.call("binaries.bind", { plugin, binary: "codex", path });
      expect(await core.plugin(plugin, "skills")).toEqual([
        { name: "one", description: "A" },
      ]);
      const { chat } = await core.open("New chat");
      const { id } = await core.conversation("send", {
        chatId: chat.id,
        providerId: plugin,
        text: "Read files",
        permission: "workspace-write",
        model: "selected",
        effort: "medium",
        operationId: "one",
        attachments: [
          {
            name: "sample.md",
            mime: "text/plain",
            data: Buffer.from("привет").toString("base64"),
          },
          { name: "pixel.png", mime: "image/png", data: png },
        ],
      });
      const waiting = await core.waitFor(id, "waiting_for_input");
      expect(waiting.choices).toEqual(["Decline", "Allow once"]);
      const answer = {
        turnId: id,
        interactionId: waiting.interactionId,
        answer: "Allow once",
      };
      await expect(
        core.call("turns.respond", { ...answer, answer: "other" }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      await core.call("turns.respond", answer);
      await expect(core.call("turns.respond", answer)).rejects.toMatchObject({
        code: "stale_interaction",
      });
      const result = await core.waitFor(id, "completed");
      expect(result.usage).toEqual({ used: 350, limit: 2000 });
      expect(result.activities).toHaveLength(2);
      expect(result.activities[0]).toMatchObject({
        id: "tool",
        status: "completed",
        detail: expect.stringContaining("hello"),
      });
      expect(result.images).toEqual([
        { name: "generated.png", mime: "image/png" },
      ]);
      expect(
        (
          await core.conversation("attachments", { turnId: id, output: true })
        )[0].data,
      ).toBe(png);
      expect(
        (await core.conversation("history", { chatId: chat.id })).at(-1).text,
      ).toBe("finished");
    } finally {
      await core.stop();
    }
  },
  15000,
);

native(
  "Codex delivers a generated image over 4 MiB of base64 and resumes without replaying it",
  async () => {
    const profile = newProfile();
    const plugin = "inf.provider-codex";
    const path = join(profile, "codex");
    const chunkSize = 1024 * 1024;
    // Match a large PNG's signature and size. An uneven pattern makes swapped
    // or repeated chunks detectable without decoding pixels in the fixture.
    const png = Buffer.alloc(3_527_737, "codex-image");
    png.write("89504e470d0a1a0a", "hex");
    const encoded = png.toString("base64");
    expect(encoded.length).toBeGreaterThan(4 * chunkSize);
    await Bun.write(join(profile, "fixture.png"), png);
    await Bun.write(
      path,
      shebang +
        `
    import assert from "node:assert/strict";
    const emit=frame=>console.log(JSON.stringify(frame));
    const threadId="image-thread";
    let resumed=false;
    for await(const line of console){
      const {id,method,params}=JSON.parse(line);
      const send=result=>emit({id,result});
      if(method==="initialize")send({userAgent:"fake"});
      if(method==="thread/start" || method==="thread/resume"){
        resumed=method==="thread/resume";
        if(resumed){
          assert.equal(params.threadId,threadId);
          assert.equal(params.excludeTurns,true);
        }
        send({thread:{id:threadId}});
      }
      if(method==="turn/start"){
        assert.equal(params.threadId,threadId);
        assert.equal(params.input.at(-1).text,resumed?"Continue":"Generate");
        const turnId=resumed?"next":"first";
        const notify=(method,extra)=>emit({method,params:{threadId,turnId,...extra}});
        send({turn:{id:turnId}});
        if(!resumed){
          const bytes=await Bun.file(import.meta.dir+"/fixture.png").arrayBuffer();
          const result=Buffer.from(bytes).toString("base64");
          notify("item/completed",{item:{id:"generated",type:"imageGeneration",status:"completed",result}});
        }
        notify("item/completed",{item:{id:"reply",type:"agentMessage",text:resumed?"resumed":"finished"}});
        notify("turn/completed",{turn:{id:turnId,status:"completed"}});
      }
    }
  `,
    );
    await chmod(path, 0o700);
    const core = start(profile);
    try {
      await core.call("binaries.bind", { plugin, binary: "codex", path });
      const { chat } = await core.open();
      const send = async (text: string) => {
        const { id } = await core.conversation("send", {
          chatId: chat.id,
          providerId: plugin,
          text,
          operationId: crypto.randomUUID(),
        });
        return core.waitFor(id, "completed");
      };
      const result = await send("Generate");
      const image = { name: "generated.png", mime: "image/png" };
      expect(result.images).toEqual([image]);
      expect(result.imagesChunked).toBe(true);
      expect(
        JSON.stringify(await core.call("state.snapshot")).length,
      ).toBeLessThan(chunkSize);
      let data = "";
      for (;;) {
        const chunks = await core.conversation("attachments", {
          turnId: result.id,
          output: true,
          index: 0,
          offset: data.length,
        });
        expect(chunks).toHaveLength(1);
        const [chunk] = chunks;
        expect(chunk).toMatchObject(image);
        expect(chunk.data.length).toBe(
          Math.min(chunkSize, encoded.length - data.length),
        );
        data += chunk.data;
        expect(chunk.more).toBe(data.length < encoded.length);
        if (!chunk.more) break;
      }
      expect(data === encoded).toBe(true);
      await send("Continue");
      const history = await core.conversation("history", { chatId: chat.id });
      expect(history.at(-1).text).toBe("resumed");
      expect(
        JSON.stringify(await core.call("state.snapshot")).length,
      ).toBeLessThan(chunkSize);
    } finally {
      await core.stop();
    }
  },
  30000,
);
