import { expect, test } from "bun:test";
import { chmod, realpath } from "node:fs/promises";
import { join } from "node:path";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import { catalog, newProfile, productionCatalog, root, start } from "./harness";

const plugin = "inf.computer-use";
const binary = { plugin, binary: "cua-driver" };
const provider = "fixture.cua";
const read = { action: "read", app: "Calculator" };
const click = {
  ...read,
  action: "click",
  title: "Basic",
  pid: 42,
  windowId: 7,
  role: "AXButton",
  label: "Seven",
};
const type = {
  ...click,
  action: "type",
  role: "AXTextField",
  label: "Number",
  text: "123",
};

// This executable speaks only to the fixture's stdio pipes.
const fake = `#!${process.execPath} --no-env-file
if(process.argv.slice(2).join(" ") !== "mcp --direct --legacy-mcp") throw Error("args");
if(process.env.DO_NOT_TRACK !== "1" || process.env.INF_FIXTURE_SECRET) throw Error("environment");
const tools = ["check_permissions","list_windows","get_window_state","click","type_text"];
for await(const line of console){
  const {id,method,params} = JSON.parse(line);
  if(method==="notifications/initialized") continue;
  let result;
  if(method==="initialize") result={protocolVersion:params.protocolVersion,serverInfo:{name:"cua-driver"}};
  else if(method==="tools/list") result={tools:tools.map(name=>({name,inputSchema:{type:"object",properties:name==="check_permissions"?{prompt:{},probe_direct_capture:{}}:{}}}))};
  else {
    const {name,arguments:a}=params;
    const target={pid:42,window_id:7};
    let data;
    if(name==="check_permissions" && a.prompt===false && a.probe_direct_capture===false) data={accessibility:true,screen_recording:true};
    if(name==="list_windows") data={windows:[{...target,is_on_screen:true,app_name:"Calculator",title:"Basic"}]};
    if(name==="get_window_state" && a.include_screenshot===false && a.pid===42 && a.window_id===7) data={...target,elements:[
      {role:"AXButton",label:"Seven",element_token:"s01234567:1"},
      {role:"AXTextField",label:"Number",value:"private",element_token:"s01234567:2"},
      {role:"AXTextField",label:"Secret",is_password:true,element_token:"s01234567:3"}
    ]};
    if(a.target?.kind==="window" && a.target.pid===42 && a.target.window_id===7 && a.delivery_mode==="background" &&
      ((name==="click" && a.element_token==="s01234567:1") ||
       (name==="type_text" && a.element_token==="s01234567:2" && a.text==="123" && a.literal===true)))
      data={effect:"confirmed",verified:true};
    result = {structuredContent:data,isError:!data};
  }
  console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
}`;

test.skipIf(process.platform === "win32")(
  "Computer Use approves once per app in a chat, then revokes on disconnect and disable",
  async () => {
    const profile = await realpath(newProfile());
    const path = join(profile, "fake-driver");
    await Bun.write(path, fake);
    await chmod(path, 0o700);
    const dir = join(root, "plugins/computer-use");
    const { server } = await readPlugin(dir);
    const installed = await buildServer(dir, server);
    await Bun.write(
      join(profile, "server.ts"),
      `
    import {definePlugin} from "@inf.codes/plugin-sdk/server";
    export default definePlugin(ctx=>ctx.providers.register({
      async run(input) {
        const results=[];
        for (const args of JSON.parse(input.text)) {
          try { results.push(await ctx.turn.callTool({name:"inf_computer_use", callId:String(results.length), arguments:args})); }
          catch (e) { results.push(e.code); }
        }
        await ctx.turn.delta({text:JSON.stringify(results)});
        return {status:"completed"};
      },respond(){return {status:"completed"}}
    }));
  `,
    );
    const fixture = await buildServer(profile, {
      id: provider,
      version: "1.0.0",
      entries: { server: "server.ts" },
      methods: ["provider.run", "provider.respond"],
      permissions: ["provider.run"],
      provider: { id: provider, name: "Fixture" },
    });
    const entries = (await Bun.file(catalog).json()).filter(
      (e: { manifest: { id: string } }) =>
        ["inf.projects", "inf.conversation"].includes(e.manifest.id),
    );
    const file = join(profile, "plugins.json");
    await Bun.write(file, JSON.stringify([...entries, installed, fixture]));
    const core = start(profile, file, {
      ...process.env,
      INF_FIXTURE_SECRET: "private",
    });
    try {
      const { chat } = await core.open();
      const send = async (args: object[], chatId = chat.id) =>
        (
          await core.conversation("send", {
            chatId,
            providerId: provider,
            text: JSON.stringify(args),
            operationId: crypto.randomUUID(),
          })
        ).id;
      const result = async (id: string) => {
        const { chatId } = await core.waitFor(id, "completed");
        const messages = await core.conversation("history", { chatId });
        return JSON.parse(messages.at(-1).text);
      };
      const respond = async (id: string, allow: boolean) => {
        const pending = await core.waitFor(id, "waiting_for_input");
        expect(pending.question).toContain("Calculator");
        expect(pending.choices).toEqual(["Deny", "Allow app in this chat"]);
        await core.call("turns.respond", {
          turnId: id,
          interactionId: pending.interactionId,
          answer: pending.choices[Number(allow)],
        });
      };
      await expect(core.plugin(plugin, "tool.run", {})).rejects.toMatchObject({
        code: "permission_denied",
      });
      expect(await result(await send([read]))).toEqual(["binary_untrusted"]);
      const approval = join(profile, "trusted-binaries.json");
      await Bun.write(
        approval,
        JSON.stringify([
          {
            plugin,
            version: server.version,
            binary: "cua-driver",
            source: "installed",
            operation: "mcp",
            path,
            sha256: new Bun.CryptoHasher("sha256").update(fake).digest("hex"),
            policy: server.binaries["cua-driver"].operations.mcp,
          },
        ]),
      );
      await chmod(approval, 0o600);
      const denied = await send([read, click]);
      await respond(denied, false);
      expect(await result(denied)).toEqual(["access_denied", "read_required"]);
      const allowed = await send([read, click, type]);
      await respond(allowed, true);
      const confirmed = { effect: "confirmed" };
      expect(await result(allowed)).toEqual([
        {
          app: "Calculator",
          title: "Basic",
          pid: 42,
          windowId: 7,
          controls: [
            { role: "AXButton", label: "Seven" },
            { role: "AXTextField", label: "Number" },
          ],
        },
        confirmed,
        confirmed,
      ]);
      expect(await result(await send([click, { ...click, pid: 43 }]))).toEqual([
        confirmed,
        "read_required",
      ]);
      const other = await core.plugin("inf.projects", "open", {
        scratch: true,
        title: "Other",
      });
      expect(await result(await send([click], other.chat.id))).toEqual([
        "read_required",
      ]);
      expect(
        await result(
          await send([{ action: "disconnect", app: read.app }, click]),
        ),
      ).toEqual([{ disconnected: true }, "read_required"]);
      const again = await send([read]);
      await respond(again, true);
      expect((await result(again))[0].pid).toBe(42);
      // Connecting a new executable invalidates old chat approvals, even
      // for an identical file. A later disconnect must not fall through
      // to the legacy grant above.
      const rows = await core.call("binaries.list", { plugin });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        ...binary,
        path: null,
        configured: false,
        bindingRevision: 0,
        install: { version: "0.91.1" },
      });
      const connect = (expectedRevision: number) =>
        core.call("binaries.bind", { ...binary, path, expectedRevision });
      await expect(
        core.call("binaries.bind", { ...binary, path }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      const receipt = await connect(0);
      expect(receipt.bindingRevision).toBeGreaterThan(0);
      expect(await core.plugin(plugin, "check")).toMatchObject({
        platform: "macos",
        ready: true,
      });
      expect(await result(await send([click]))).toEqual(["read_required"]);
      await expect(connect(0)).rejects.toMatchObject({
        code: "revision_conflict",
      });
      const disconnect = (expectedRevision: number) =>
        core.call("binaries.unbind", { ...binary, expectedRevision });
      await expect(core.call("binaries.unbind", binary)).rejects.toMatchObject({
        code: "invalid_params",
      });
      await expect(disconnect(0)).rejects.toMatchObject({
        code: "revision_conflict",
      });
      const connected = await send([read, click]);
      await respond(connected, true);
      expect((await result(connected))[1]).toEqual(confirmed);
      await disconnect(receipt.bindingRevision);
      await expect(core.plugin(plugin, "check")).rejects.toMatchObject({
        code: "binary_untrusted",
      });
      expect(await result(await send([click, read]))).toEqual([
        "read_required",
        "binary_untrusted",
      ]);
      const [detached] = await core.call("binaries.list", { plugin });
      expect(detached.path).toBeNull();
      await connect(detached.bindingRevision);
      const final = await send([read]);
      await respond(final, true);
      expect((await result(final))[0].pid).toBe(42);
      for (const enabled of [false, true])
        await core.call("plugins.enable", { id: plugin, enabled });
      expect(await result(await send([click]))).toEqual(["read_required"]);
    } finally {
      await core.stop();
    }
  },
  15000,
);

test("local installer rejects stale requests and never accepts a client URL or destination", async () => {
  const core = start();
  try {
    const [row] = await core.call("binaries.list", { plugin });
    expect(row.install).toMatchObject({ version: "0.91.1" });
    if (!row.install.supported) return;
    const request = {
      ...binary,
      sha256: row.install.sha256,
      expectedRevision: row.bindingRevision,
    };
    for (const extra of [
      { url: "https://example.org/other" },
      { path: "/tmp/other" },
      { args: ["other"] },
    ]) {
      await expect(
        core.call("binaries.install", { ...request, ...extra }),
      ).rejects.toMatchObject({ code: "invalid_params" });
    }
    for (const stale of [
      { sha256: "0".repeat(64) },
      { expectedRevision: -1 },
    ]) {
      await expect(
        core.call("binaries.install", { ...request, ...stale }),
      ).rejects.toMatchObject({ code: "revision_conflict" });
    }
    await core.call("plugins.enable", { id: plugin, enabled: false });
    await expect(core.call("binaries.install", request)).rejects.toMatchObject({
      code: "plugin_disabled",
    });
    expect(await core.call("binaries.list", { plugin })).toEqual([row]);
  } finally {
    await core.stop();
  }
});

// Explicit opt-in. Start a real driver in a fresh profile and query only its
// capabilities and permissions. Do not enumerate windows or send any input.
test.skipIf(process.env.INF_TEST_CUA !== "1")(
  "verified Cua setup survives restart, detects tampering and reconnects from cache",
  async () => {
    const profile = await realpath(newProfile());
    const env = {
      ...process.env,
      HOME: profile,
      TMPDIR: profile,
      INF_OFFICIAL_CATALOG: "off",
      INF_DISABLE_PROVIDER_DISCOVERY: "1",
    };
    let core = start(profile, productionCatalog, env);
    const inspect = async () =>
      (await core.call("binaries.list", { plugin }))[0];
    const install = async () => {
      const row = await inspect();
      expect(row.install.supported).toBe(true);
      return core.call("binaries.install", {
        ...binary,
        sha256: row.install.sha256,
        expectedRevision: row.bindingRevision,
      });
    };
    try {
      const receipt = await install();
      expect(receipt.path).toContain(
        join("native-packages", plugin, binary.binary),
      );
      expect((await inspect()).install.managed).toBe(true);
      const status = await core.plugin(plugin, "check");
      expect(status.version).toBe((await inspect()).install.version);
      expect(status.platform).toBe(
        process.platform === "win32"
          ? "windows"
          : process.platform === "darwin"
            ? "macos"
            : "linux",
      );
      await core.stop();
      core = start(profile, productionCatalog, env);
      expect((await inspect()).configured).toBe(true);
      expect((await core.plugin(plugin, "check")).version).toBe(status.version);
      await core.call("binaries.unbind", {
        ...binary,
        expectedRevision: receipt.bindingRevision,
      });
      expect((await inspect()).install.cached).toBe(true);
      await expect(core.plugin(plugin, "check")).rejects.toMatchObject({
        code: "binary_untrusted",
      });
      expect((await install()).path).toBe(receipt.path);
      const companion = join(
        profile,
        "native-packages",
        plugin,
        binary.binary,
        (await inspect()).install.sha256,
        "LICENSE",
      );
      await Bun.write(companion, "fixture");
      expect((await inspect()).configured).toBe(false);
      await expect(core.plugin(plugin, "check")).rejects.toMatchObject({
        code: "binary_untrusted",
      });
      const repaired = await install();
      expect(repaired.sha256).toBe(receipt.sha256);
      expect((await inspect()).configured).toBe(true);
    } finally {
      await core.stop();
    }
  },
  420000,
);
