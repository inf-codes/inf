import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { productionCatalog, start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

// Keep both ACP providers connected so a shared catalog or slash-command
// lookup would surface the wrong agent's data. No user CLI or login is needed.
async function executable(home: string, binary: "agy" | "agent") {
  const path = join(home, binary);
  await Bun.write(
    path,
    `#!${process.execPath} --no-env-file
import assert from "node:assert/strict";
const agy = ${binary === "agy"};
if (agy && process.argv[2] === "usage") {
  assert.equal(process.argv[3], "--json");
  console.log(JSON.stringify({command:{data:{groups:[]}}}));
  process.exit(0);
}
if (agy) assert.deepEqual(process.argv.slice(2, 4), ["acp", "--stdio"]);
const model = agy ? "gravity" : "generic";
const name = agy ? "Gravity model" : "Generic model";
const sessionId = "test";
const send = frame => console.log(JSON.stringify({jsonrpc:"2.0", ...frame}));
const update = update => send({method:"session/update", params:{sessionId,update}});
let thinking = false;
for await (const line of console) {
  const {id,method,params} = JSON.parse(line);
  const reply = result => send({id,result});
  if (method === "initialize") {
    reply({protocolVersion:1,agentCapabilities:{}});
  } else if (method === "session/new") {
    update({sessionUpdate:"available_commands_update",availableCommands:[{name:model,description:name+" command"}]});
    reply({sessionId,configOptions:[
      {id:"model",currentValue:model,options:[{value:model,name}]},
      {id:"thinking",name:"Thinking",type:"boolean",currentValue:false}
    ]});
  } else if (method === "session/set_config_option") {
    assert.equal(params.configId,"thinking");
    thinking = params.value;
    reply({});
  } else if (method === "session/prompt") {
    assert.ok(agy && thinking);
    assert.ok(params.prompt.some(p => p.text.trim() === "/gravity"));
    update({sessionUpdate:"agent_message_chunk", content:{type:"text",text:"Gravity completed"}});
    reply({stopReason:"end_turn"});
  } else throw Error(method);
}`,
  );
  await chmod(path, 0o700);
  return path;
}

test.skipIf(process.platform === "win32")(
  "Antigravity connects in Settings and sends its own ACP command, model and options",
  async () => {
    const { browser, connect, errors, home } = await desktopHarness();
    const core = start(undefined, productionCatalog);
    const page = browser.pages()[0];
    const id = "inf.provider-antigravity";
    const calls: string[] = [];
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const picker = button("Model and reasoning");
    const gravity = button("Show models for Antigravity");
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    try {
      await core.open();
      await core.call("binaries.bind", {
        plugin: "inf.provider-acp",
        binary: "agent",
        path: await executable(home, "agent"),
      });
      await connect(page, async (method, params) => {
        const rpc = params as { plugin: string; method: string };
        if (method === "plugin.call" && rpc.plugin === id)
          calls.push(rpc.method);
        return core.call(method, params);
      });
      await picker.click();
      await button("Show models for ACP").click();
      await button("Generic model").waitFor();
      expect(await gravity.count()).toBe(0);
      expect(calls).toEqual([]);
      await page.keyboard.press("Escape");
      await button("Settings").click();
      const section = page.getByRole("region", { name: "Antigravity" });
      await button("Configure Antigravity").click();
      await section.getByText("agy login", { exact: true }).waitFor();
      await section
        .getByLabel("Executable path")
        .fill(await executable(home, "agy"));
      await button("Connect & check").click();
      await section.getByText("Connected · 1 model").waitFor();
      expect(await section.getByText("codex login").count()).toBe(0);
      const toggle = section.getByRole("switch", { name: "Antigravity" });
      await toggle.click();
      await section.getByText(/CLI · Disabled/).waitFor();
      await button("Close settings").click();
      await picker.click();
      await button("Show models for ACP").waitFor();
      expect(await gravity.count()).toBe(0);
      await page.keyboard.press("Escape");
      await button("Settings").click();
      await toggle.click();
      await section.getByText(/CLI · Available/).waitFor();
      await button("Close settings").click();
      await picker.click();
      await gravity.click();
      await page
        .getByRole("combobox", { name: "Thinking", exact: true })
        .click();
      await page.getByRole("option", { name: "On", exact: true }).click();
      await button("Gravity model").click();
      await picker.filter({ hasText: "Gravity model" }).waitFor();
      await input.fill("/");
      const command = page.getByRole("button", {
        name: /Gravity model command/,
      });
      await command.waitFor();
      expect(await page.getByText("Generic model command").count()).toBe(0);
      await command.click();
      expect(await input.inputValue()).toBe("/gravity ");
      await button("Send message").click();
      await page.getByText("Gravity completed", { exact: true }).waitFor();
      expect((await core.call("state.snapshot")).turns).toMatchObject([
        { providerId: id, model: "gravity", status: "completed" },
      ]);
      expect([...calls].sort()).toEqual(["catalog", "limits"]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  30000,
);
