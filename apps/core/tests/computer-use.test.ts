import { expect, test } from "bun:test";
import { chmod, realpath } from "node:fs/promises";
import { join } from "node:path";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import { catalog, newProfile, root, start } from "./harness";

const plugin = "inf.computer-use";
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
const tools = ["check_permissions","list_windows","get_window_state","click","type_text"];
for await(const line of console){
  const {id,method,params} = JSON.parse(line);
  if(method==="notifications/initialized") continue;
  let result;
  if(method==="initialize") result={protocolVersion:params.protocolVersion,serverInfo:{name:"cua-driver"}};
  else if(method==="tools/list") result={tools:tools.map(name=>({name,inputSchema:{type:"object"}}))};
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
    const core = start(profile, file);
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
      for (const enabled of [false, true])
        await core.call("plugins.enable", { id: plugin, enabled });
      expect(await result(await send([click]))).toEqual(["read_required"]);
    } finally {
      await core.stop();
    }
  },
  15000,
);
