import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

async function executable(path: string) {
  await Bun.write(
    path,
    `#!${process.execPath} --no-env-file
const sessionId = "test";
const isFreehand = process.argv[2] === "acp";
const configOptions = isFreehand ? [] : [
  {id:"model",currentValue:"local",options:[{value:"local",name:"Local model"}]},
  {id:"thinking",name:"Thinking",type:"boolean",currentValue:false},
];
let thinking = false;
for await (const line of console) {
  const {id, method, params} = JSON.parse(line);
  const emit = frame => console.log(JSON.stringify({jsonrpc:"2.0", ...frame}));
  if (method === "initialize") emit({id, result:{protocolVersion:1, agentCapabilities:{}}});
  else if (method === "session/new") emit({id, result:{sessionId, configOptions}});
  else if (method === "session/set_config_option" && params.configId === "thinking") {
    thinking = params.value;
    emit({id,result:{}});
  }
  else if (method === "session/prompt") {
    if (params.prompt[0]?.text === "Wait for cancel") continue;
    const text = isFreehand ? "Freehand completed" : "Thinking " + thinking;
    emit({method:"session/update", params:{sessionId, update:{sessionUpdate:"agent_message_chunk", content:{type:"text", text}}}});
    emit({id, result:{stopReason:"end_turn"}});
  } else throw Error(method);
}`,
  );
  await chmod(path, 0o700);
}

test.skipIf(process.platform === "win32")(
  "Freehand is an explicit per-chat override and never changes the default or stores full access",
  async () => {
    const { browser, connect, errors, home } = await desktopHarness();
    const core = start();
    const page = browser.pages()[0];
    const id = "inf.provider-freehand";
    const path = join(home, "freehand");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const toggle = page
      .getByRole("form")
      .getByRole("switch", { name: "Freehand" });
    const active = () => toggle.getAttribute("aria-checked");
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    const picker = button("Model and reasoning");
    const shot = async (label: string) => {
      if (process.env.INF_UI_EVIDENCE)
        await page.screenshot({
          path: join(home, `${label}.png`),
          animations: "disabled",
        });
    };
    if (process.env.INF_UI_EVIDENCE) console.info("Freehand evidence", home);
    try {
      await executable(path);
      expect(
        Bun.spawnSync(["git", "init", "-q", join(home, "Atlas")]).exitCode,
      ).toBe(0);
      await core.useEchoFixture();
      await core.call("binaries.bind", {
        plugin: "inf.provider-acp",
        binary: "agent",
        path,
      });
      await core.plugin("inf.projects", "open", {
        path: join(home, "Atlas"),
        title: "Original chat",
      });
      await connect(page, core.call);
      await input.waitFor();
      expect(await toggle.count()).toBe(0);
      await button("Settings").click();
      await button("Configure Freehand").click();
      const settings = page.getByRole("region", {
        name: "Freehand",
        exact: true,
      });
      await settings.getByText("freehand login").waitFor();
      await settings.getByLabel("Executable path").fill(path);
      await settings
        .getByRole("button", { name: "Connect", exact: true })
        .click();
      await settings.getByText(/CLI · Available/).waitFor();
      await button("Close settings").click();
      await button("New chat in Atlas").click();
      await page.getByPlaceholder("Start a new chat…").waitFor();
      await picker.filter({ hasText: "Local echo" }).waitFor();
      await picker.click();
      expect(await button("Show models for Freehand").count()).toBe(0);
      await button("Show models for ACP").click();
      await page
        .getByRole("combobox", { name: "Thinking", exact: true })
        .click();
      await page.getByRole("option", { name: "On", exact: true }).click();
      await button("Local model").click();
      await picker.filter({ hasText: "Local model" }).waitFor();
      await input.fill("Keep my draft");
      await shot("off");
      await toggle.click();
      await page
        .getByRole("dialog")
        .getByText(/without asking/)
        .waitFor();
      await button("Enable Freehand").click({ trial: true });
      await shot("warning");
      await button("Cancel").click();
      expect(await active()).toBe("false");
      await toggle.click();
      await button("Enable Freehand").click();
      await expect.poll(active).toBe("true");
      expect(await input.inputValue()).toBe("Keep my draft");
      expect(await picker.count()).toBe(0);
      await shot("on");
      await button("Send message").click();
      await page.getByText("Freehand completed", { exact: true }).waitFor();
      await expect.poll(active).toBe("true");
      const [turn] = (await core.call("state.snapshot")).turns;
      expect(turn).toMatchObject({ providerId: id, permission: "full" });
      expect(
        (await core.conversation("getProvider", { chatId: turn.chatId }))
          .providerId,
      ).toBe("inf.provider-acp");
      expect((await core.conversation("getProvider", {})).providerId).toBe(
        "inf.provider-test",
      );
      await button("Original chat").click();
      await expect.poll(active).toBe("false");
      await button("New chat in Atlas").click();
      await page.getByPlaceholder("Start a new chat…").waitFor();
      await expect.poll(active).toBe("false");
      await toggle.click();
      await button("Enable Freehand").click();
      await expect.poll(active).toBe("true");
      await button("Original chat").click();
      await button("New chat in Atlas").click();
      await page.getByPlaceholder("Start a new chat…").waitFor();
      await expect.poll(active).toBe("false");
      await button("Keep my draft").click();
      await expect.poll(active).toBe("true");
      await input.fill("Wait for cancel");
      await button("Send message").click();
      await button("Stop").waitFor();
      expect(await toggle.isDisabled()).toBe(true);
      await input.fill("Queued follow-up");
      await button("Queue message").click();
      const queue = page.getByRole("group", { name: "Queued messages" });
      await queue
        .getByText("Freehand · Full access", { exact: true })
        .waitFor();
      expect(
        await core.conversation("queued", { chatId: turn.chatId }),
      ).toMatchObject([{ text: "Queued follow-up", providerId: id }]);
      await button("Stop").click();
      await queue.getByText(/Queue paused/).waitFor();
      await toggle.click();
      await queue
        .getByText("Freehand · Full access", { exact: true })
        .waitFor();
      await button("Remove from queue").click();
      await queue.waitFor({ state: "detached" });
      await picker.filter({ hasText: "Local model" }).waitFor();
      await input.fill("Back to normal");
      await button("Send message").click();
      await page.getByText("Thinking true", { exact: true }).waitFor();
      const normal = (await core.call("state.snapshot")).turns[2];
      expect(normal).toMatchObject({
        providerId: "inf.provider-acp",
        model: "local",
      });
      expect(normal.permission).not.toBe("full");
      await page.setViewportSize({ width: 375, height: 812 });
      await toggle.click();
      await button("Enable Freehand").click();
      await expect.poll(active).toBe("true");
      await input.fill("Stay here");
      await shot("mobile");
      await page.reload();
      await expect.poll(active).toBe("false");
      expect(await input.inputValue()).toBe("Stay here");
      await toggle.click();
      await button("Enable Freehand").click();
      await expect.poll(active).toBe("true");
      await core.call("binaries.bind", {
        plugin: id,
        binary: "freehand",
        path,
      });
      await expect.poll(active).toBe("false");
      await toggle.click();
      await button("Enable Freehand").click();
      await expect.poll(active).toBe("true");
      await core.call("plugins.enable", { id, enabled: false });
      await toggle.waitFor({ state: "detached" });
      await picker.waitFor();
      await core.call("plugins.enable", { id, enabled: true });
      await expect.poll(active).toBe("false");
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  35000,
);

test.skipIf(process.platform === "win32")(
  "Inf Control asks per Freehand message and automation approval stays with the task",
  async () => {
    const { browser, connect, errors, home } = await desktopHarness();
    const core = start();
    const page = browser.pages()[0];
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const id = "inf.provider-freehand";
    const path = join(home, "freehand");
    try {
      await executable(path);
      await core.useEchoFixture();
      const { chat } = await core.plugin("inf.projects", "open", {
        scratch: true,
        title: "Main",
      });
      await core.call("binaries.bind", {
        plugin: id,
        binary: "freehand",
        path,
      });
      await connect(page, core.call);
      await page.getByRole("heading", { name: "Main", exact: true }).waitFor();
      const request = await core.plugin("inf.inf-control", "request", {
        chatId: chat.id,
        arguments: {
          action: "start",
          title: "Helper",
          provider: "freehand",
          message: "Review the build.",
        },
      });
      expect(request.status).toBe("awaiting_confirmation");
      await button("Review request for Helper").click();
      await page
        .getByText(/Freehand will have full access for this message/)
        .waitFor();
      await button("Allow full access once").click();
      await expect
        .poll(async () => (await core.call("state.snapshot")).turns[0]?.status)
        .toBe("completed");
      const [turn] = (await core.call("state.snapshot")).turns;
      expect(turn).toMatchObject({ providerId: id, permission: "full" });
      // Reopen with a fresh snapshot. The editor pins the owner's snapshot
      // when opened and should never rely on a grant from the chat switch.
      await page.reload();
      await button("Automations").click();
      await page
        .getByRole("main", { name: "Automations" })
        .getByRole("button", { name: "Create task" })
        .click();
      const form = page.getByRole("dialog", { name: "New task" });
      await form.getByLabel("Source chat").selectOption(turn.chatId);
      await form.getByLabel("Title").fill("Follow up");
      await form.getByLabel("Agent instruction").fill("Compare changes.");
      const create = form.getByRole("button", { name: "Create task" });
      expect(await create.isDisabled()).toBe(true);
      await form
        .getByRole("checkbox", { name: /Allow Freehand full access/ })
        .click();
      await create.click();
      await form.waitFor({ state: "hidden" });
      expect(await core.plugin("inf.automation", "tasks")).toMatchObject([
        { source: turn.chatId, agent: { provider: id, permission: "full" } },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  30000,
);
