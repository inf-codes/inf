import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { chmod, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  newProfile,
  productionCatalog,
  start,
} from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

// Shadow every real CLI, including installed system copies. A non-executable
// file makes a candidate ineligible for automatic binding.
async function profile(home: string, cli?: "agy" | "claude") {
  const bin = join(home, ".local/bin");
  await mkdir(bin, { mode: 0o700, recursive: true });
  const marker = join(home, "model-prompted");
  const launched = join(home, "cli-launched");
  for (const name of ["codex", "agy", "claude", "agent", "gh", "inf-dots"]) {
    const path = join(bin, name);
    await Bun.write(
      path,
      `#!${process.execPath} --no-env-file
await Bun.write(${JSON.stringify(launched)}, "${name}");
if (process.argv[2] === "usage") {
  console.log(JSON.stringify({command:{data:{groups:[]}}}));
  process.exit(0);
}
for await (const line of console) {
  const { id, method, params, type } = JSON.parse(line);
  const send = frame => console.log(JSON.stringify({ jsonrpc: "2.0", ...frame }));
  if (type === "user" || method === "session/prompt" || method === "turn/start")
    await Bun.write(${JSON.stringify(marker)}, "${name}");
  if (type === "user") {
    send({type: "result", subtype: "success", result: "Claude completed"});
  } else if (method === "initialize") send({id, result: {protocolVersion: 1, agentCapabilities: {}}});
  else if (method === "initialized") continue;
  else if (method === "account/read") send({id,result:{account:null}});
  else if (method === "account/rateLimits/read") send({id,result:{}});
  else if (method === "model/list") send({id,result:{data:[]}});
  else if (method === "session/new") send({id, result: {sessionId: "test", models:{
    currentModelId:"agy", availableModels:[{modelId:"agy",name:"Antigravity"}]
  }}});
  else if (method === "session/prompt") {
    send({method: "session/update", params: {sessionId: params.sessionId, update: {
      sessionUpdate: "agent_message_chunk", content: {type: "text", text: "Antigravity completed"}
    }}});
    send({id, result: {stopReason: "end_turn"}});
  } else throw Error(method);
}`,
    );
    await chmod(path, !cli || cli === name ? 0o700 : 0o600);
  }
  const core = start(undefined, productionCatalog, {
    HOME: home,
    PATH: `${bin}:/usr/bin:/bin`,
    INF_DISABLE_PROVIDER_DISCOVERY: "0",
  });
  return { core, marker, launched, bin };
}

test.skipIf(process.platform === "win32")(
  "detection never reroutes automation, Notebook or explicit chat preferences",
  async () => {
    const { core, launched } = await profile(newProfile(), "agy");
    try {
      const { chat } = await core.open();
      const chatId = chat.id;
      const current = () => core.conversation("getProvider", { chatId });
      expect(await current()).toMatchObject({
        providerId: "inf.provider-notes",
        suggestedProviderId: "inf.provider-antigravity",
      });
      await expect(
        core.conversation("send", {
          chatId,
          text: "No destination",
          operationId: "no-agent",
        }),
      ).rejects.toMatchObject({ code: "invalid_params" });
      await core.conversation("setDefaultProvider", {
        providerId: "inf.provider-notes",
        expectedRevision: 0,
      });
      expect((await current()).suggestedProviderId).toBeUndefined();
      await core.conversation("setProvider", {
        chatId,
        providerId: "inf.provider-codex",
        expectedRevision: 0,
      });
      expect((await current()).providerId).toBe("inf.provider-codex");
      expect((await current()).suggestedProviderId).toBeUndefined();
      expect(await Bun.file(launched).exists()).toBe(false);
    } finally {
      await core.stop();
    }
  },
);

test.skipIf(process.platform === "win32")(
  "Settings exposes detected CLIs, respects disconnects and keeps executable paths local",
  async () => {
    const { browser, connect, errors, home } = await desktopHarness();
    const { core, marker, bin } = await profile(home);
    const page = browser.pages()[0];
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const claude = page.getByRole("region", { name: "Claude Code" });
    const scan = button("Check installed CLIs");
    const remote: string[] = [];
    const catalogs: string[] = [];
    let scans = 0;
    try {
      await connect(page, async (method, args) => {
        const rpc = args as { plugin: string; method: string };
        if (
          method === "plugin.call" &&
          ["check", "catalog"].includes(rpc.method)
        ) {
          catalogs.push(`${rpc.plugin}/${rpc.method}`);
        }
        if (method === "network.list")
          return {
            ...(await core.call(method, args)),
            peers: [{ deviceId: "laptop", role: "node", online: true }],
          };
        if (method === "network.call") {
          const call = args as { method: string; params: object };
          remote.push(call.method);
          if (call.method.startsWith("binaries.")) throw Error(call.method);
          return core.call(call.method, call.params);
        }
        if (method === "binaries.discover") scans++;
        return core.call(method, args);
      });
      const expected = [
        "inf.provider-antigravity/catalog",
        "inf.provider-codex/check",
      ];
      await expect.poll(() => [...catalogs].sort()).toEqual(expected);
      await button("Settings").click();
      await page.getByText("Codex App Server · Available").waitFor();
      await page.getByText("Antigravity CLI · Available").waitFor();
      await page.getByText("ACP · Not configured").waitFor();
      await claude.getByText("Claude Code CLI · Available").waitFor();
      expect(await page.getByLabel("Executable path").count()).toBe(0);
      await button("Configure Claude Code").click();
      await claude.getByText(/up to 48 hours/).waitFor();
      const input = claude.getByLabel("Executable path");
      expect(await input.inputValue()).toBe(
        await realpath(join(bin, "claude")),
      );
      await button("Disconnect").click();
      await claude.getByText("Claude Code CLI · Disconnected").waitFor();
      await scan.click();
      await expect.poll(() => scans).toBe(1);
      await expect.poll(() => scan.isEnabled()).toBe(true);
      await claude.getByText("Claude Code CLI · Disconnected").waitFor();
      await button("Connect").click();
      await claude.getByText("Claude Code CLI · Available").waitFor();

      await page
        .getByRole("combobox", { name: "Computer", exact: true })
        .click();
      await page.getByRole("option", { name: "laptop", exact: true }).click();
      await page.getByText("Agents on laptop").waitFor();
      await claude.getByText("Claude Code CLI · Available").waitFor();
      await scan.click();
      await expect
        .poll(() => remote.filter((m) => m === "plugins.list").length)
        .toBe(2);
      expect(remote.some((m) => m.startsWith("binaries."))).toBe(false);
      expect(await button("Configure Claude Code").count()).toBe(0);
      expect(await page.getByLabel("Executable path").count()).toBe(0);
      expect(scans).toBe(1);
      expect([...catalogs].sort()).toEqual(expected);
      expect(await Bun.file(marker).exists()).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  30000,
);

test.skipIf(process.platform === "win32")(
  "a previous five-minute approval shows the saved path and new limit before reconnecting",
  async () => {
    const { browser, connect, errors, home } = await desktopHarness();
    const { core: first, marker, bin } = await profile(home, "claude");
    const page = browser.pages()[0];
    await first.call("binaries.list");
    await first.stop();
    const db = new Database(join(first.profile, "core.sqlite"), {
      create: false,
    });
    try {
      db.run(`UPDATE native_bindings SET version='0.1.0',
                operations=json_set(operations,'$.prompt.timeoutMs',300000)
              WHERE binary='claude'`);
    } finally {
      db.close();
    }
    const core = start(first.profile, productionCatalog, { HOME: home });
    try {
      await connect(page, core.call);
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      const claude = page.getByRole("region", { name: "Claude Code" });
      await claude.getByText("Claude Code CLI · Reconnect required").waitFor();
      await claude
        .getByRole("button", { name: "Configure Claude Code" })
        .click();
      await claude.getByText(/Check the executable path.*48 hours/).waitFor();
      expect(await claude.getByLabel("Executable path").inputValue()).toBe(
        await realpath(join(bin, "claude")),
      );
      await claude
        .getByRole("button", { name: "Connect", exact: true })
        .click();
      await claude.getByText("Claude Code CLI · Available").waitFor();
      expect(await Bun.file(marker).exists()).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  30000,
);

test.skipIf(process.platform === "win32")(
  "returning from the terminal detects a new CLI without opening Settings",
  async () => {
    const { browser, connect, errors, home } = await desktopHarness();
    const { core, marker, bin } = await profile(home, "agy");
    const page = browser.pages()[0];
    try {
      await connect(page, core.call);
      const picker = page.getByRole("button", { name: "Model and reasoning" });
      await picker.filter({ hasText: "Antigravity" }).waitFor();
      await chmod(join(bin, "claude"), 0o700);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect
        .poll(async () => {
          const { plugins } = await core.call("state.snapshot");
          return plugins.find(
            (p: { id: string }) => p.id === "inf.provider-claude",
          ).configured;
        })
        .toBe(true);
      expect(await Bun.file(marker).exists()).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  30000,
);

for (const [cli, name, agent] of [
  ["agy", "Antigravity", "antigravity"],
  ["claude", "Claude Code", "claude"],
] as const) {
  test.skipIf(process.platform === "win32")(
    `a lone ${name} can send the first message without manual setup`,
    async () => {
      const { browser, connect, errors, home } = await desktopHarness();
      const { core, marker } = await profile(home, cli);
      const page = browser.pages()[0];
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      try {
        // Cover both an existing empty chat and the first scratch draft.
        if (cli === "claude") await core.open();
        await connect(page, core.call);
        await button("Model and reasoning").filter({ hasText: name }).waitFor();
        await button("Settings").click();
        await page
          .getByRole("combobox", { name: "Default provider" })
          .filter({ hasText: `Automatic · ${name}` })
          .waitFor();
        await button("Close settings").click();
        await page
          .getByRole("textbox", { name: "Message", exact: true })
          .fill("Hello");
        expect(await Bun.file(marker).exists()).toBe(false);
        await button("Send message").click();
        await page
          .getByText(
            cli === "claude" ? "Claude completed" : "Antigravity completed",
            { exact: true },
          )
          .waitFor();
        const { turns } = await core.call("state.snapshot");
        expect(turns).toMatchObject([
          { providerId: `inf.provider-${agent}`, status: "completed" },
        ]);
        expect(await Bun.file(marker).text()).toBe(cli);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
        await core.stop();
      }
    },
    30000,
  );
}
