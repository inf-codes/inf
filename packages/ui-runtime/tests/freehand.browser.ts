import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

async function executable(path: string) {
  await Bun.write(
    path,
    `#!${process.execPath} --no-env-file
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "models") {
  if (await Bun.file(${JSON.stringify(`${path}.offline`)}).exists()) process.exit(1);
  console.log("fh-alpha  (Alpha)");
  console.log("fh-beta  (Beta)");
  process.exit(0);
}
const sessionId = "test";
const isFreehand = args.at(-1) === "acp";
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
    if (params.prompt.some(part => part.text === "Wait for cancel")) continue;
    const text = isFreehand ? "Freehand " + args.join(" ") : "Thinking " + thinking;
    emit({method:"session/update", params:{sessionId, update:{sessionUpdate:"agent_message_chunk", content:{type:"text", text}}}});
    emit({id, result:{stopReason:"end_turn"}});
  } else throw Error(method);
}`,
  );
  await chmod(path, 0o700);
}

test.skipIf(process.platform === "win32")(
  "The shared picker sends Freehand models and effort with per-chat full access",
  async () => {
    const { browser, connect, errors, home } = await desktopHarness();
    const core = start();
    const page = browser.pages()[0];
    const id = "inf.provider-freehand";
    const path = join(home, "freehand");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    const picker = button("Model and reasoning");
    const freehand = button("Show models for Freehand");
    const full = button("Full access");
    const acp = button("Show models for ACP");
    const search = page.getByRole("searchbox");
    const selected = (name: string) =>
      picker.filter({ hasText: name }).waitFor();
    const closePicker = async () => {
      await page.keyboard.press("Escape");
      await search.waitFor({ state: "hidden" });
    };
    const selectAlpha = async () => {
      await picker.click();
      await freehand.click();
      await button("Alpha").click();
    };
    const enable = async () => {
      await selectAlpha();
      await button("Enable Freehand").click();
      await selected("Alpha");
      await full.waitFor();
    };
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
      await picker.click();
      await acp.waitFor();
      expect(await freehand.count()).toBe(0);
      await closePicker();
      await button("Settings").click();
      await button("Configure Freehand").click();
      const settings = page.getByRole("region", {
        name: "Freehand",
        exact: true,
      });
      await settings.getByText("freehand login").waitFor();
      await settings.getByLabel("Executable path").fill(path);
      await settings
        .getByRole("button", { name: "Connect & check", exact: true })
        .click();
      await settings.getByText("Connected · 2 models").waitFor();
      await button("Close settings").click();
      await button("New chat in Atlas").click();
      await page.getByPlaceholder("Start a new chat…").waitFor();
      await selected("Local echo");
      expect(
        await page
          .getByRole("form")
          .getByRole("switch", { name: "Freehand" })
          .count(),
      ).toBe(0);
      await picker.click();
      await freehand.waitFor();
      await acp.click();
      await page
        .getByRole("combobox", { name: "Thinking", exact: true })
        .click();
      await page.getByRole("option", { name: "On", exact: true }).click();
      await button("Local model").click();
      await selected("Local model");
      await input.fill("Keep my draft");
      await shot("off");
      await selectAlpha();
      await page
        .getByRole("dialog")
        .getByText(/without asking/)
        .waitFor();
      await button("Enable Freehand").click({ trial: true });
      await shot("warning");
      await button("Cancel").click();
      await selected("Local model");
      expect(await full.count()).toBe(0);
      expect(await input.inputValue()).toBe("Keep my draft");
      await enable();
      expect(await input.inputValue()).toBe("Keep my draft");
      await picker.click();
      const slider = page.getByRole("slider", { name: "Reasoning effort" });
      await slider.waitFor();
      await shot("picker");
      const levels = await page
        .locator('[data-slot="slider-track"] [title]')
        .evaluateAll((steps) =>
          steps.map((step) => step.getAttribute("title")),
        );
      expect(levels).toContain("High");
      await slider.press("Home");
      for (let n = 0; n < levels.indexOf("High"); n++)
        await slider.press("ArrowRight");
      await closePicker();
      await selected("High");
      await shot("on");
      await button("Send message").click();
      await page
        .getByText("Freehand --model fh-alpha --effort high acp", {
          exact: true,
        })
        .waitFor();
      await selected("Alpha");
      const [turn] = (await core.call("state.snapshot")).turns;
      expect(turn).toMatchObject({
        providerId: id,
        permission: "full",
        model: "fh-alpha",
        effort: "high",
      });
      expect(
        (await core.conversation("getProvider", { chatId: turn.chatId }))
          .providerId,
      ).toBe("inf.provider-acp");
      expect((await core.conversation("getProvider", {})).providerId).toBe(
        "inf.provider-test",
      );
      // The grant belongs to this provider on this computer in this chat.
      // A model change within it should not need a second confirmation.
      await picker.click();
      await search.fill("Freehand beta");
      await button("Beta").click();
      await selected("Beta");
      expect(await button("Enable Freehand").count()).toBe(0);
      await input.fill("Change the model");
      await button("Send message").click();
      await page
        .getByText("Freehand --model fh-beta --effort high acp", {
          exact: true,
        })
        .waitFor();
      await button("Original chat").click();
      await selected("Local echo");
      await button("New chat in Atlas").click();
      await page.getByPlaceholder("Start a new chat…").waitFor();
      await selected("Local echo");
      await enable();
      await button("Original chat").click();
      await button("New chat in Atlas").click();
      await page.getByPlaceholder("Start a new chat…").waitFor();
      await selected("Local echo");
      await button("Keep my draft").click();
      await selected("Beta");
      await input.fill("Wait for cancel");
      await button("Send message").click();
      await button("Stop").waitFor();
      await selected("Beta");
      expect(await full.isDisabled()).toBe(true);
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
      await picker.click();
      await acp.click();
      await button("Local model").click();
      await selected("Local model");
      expect(await full.count()).toBe(0);
      await queue
        .getByText("Freehand · Full access", { exact: true })
        .waitFor();
      await button("Remove from queue").click();
      await queue.waitFor({ state: "detached" });
      await input.fill("Back to normal");
      await button("Send message").click();
      await page.getByText("Thinking true", { exact: true }).waitFor();
      const normal = (await core.call("state.snapshot")).turns.at(-1);
      expect(normal).toMatchObject({
        providerId: "inf.provider-acp",
        model: "local",
      });
      expect(normal.permission).not.toBe("full");
      await page.setViewportSize({ width: 375, height: 812 });
      await enable();
      await input.fill("Stay here");
      await shot("mobile");
      await full.click();
      await selected("Local model");
      expect(await input.inputValue()).toBe("Stay here");
      await enable();
      await page.reload();
      await selected("Local model");
      expect(await input.inputValue()).toBe("Stay here");
      await enable();
      await core.call("binaries.bind", {
        plugin: id,
        binary: "freehand",
        path,
      });
      await selected("Local model");
      await enable();
      await core.call("plugins.enable", { id, enabled: false });
      await selected("Local model");
      await picker.click();
      await acp.waitFor();
      expect(await freehand.count()).toBe(0);
      await closePicker();
      await core.call("plugins.enable", { id, enabled: true });
      await picker.click();
      await freehand.waitFor();
      await closePicker();
      await selected("Local model");
      await page.setViewportSize({ width: 1200, height: 800 });
      await button("Settings").click();
      await page.getByRole("combobox", { name: "Default provider" }).click();
      await page.getByRole("option", { name: "Freehand", exact: true }).click();
      await expect
        .poll(
          async () => (await core.conversation("getProvider", {})).providerId,
        )
        .toBe(id);
      await button("Close settings").click();
      await button("New chat in Atlas").click();
      await selected("Freehand");
      await input.fill("Confirm first");
      expect(await button("Send message").isDisabled()).toBe(true);
      await button("Review access").click();
      await button("Enable Freehand").click();
      await full.waitFor();
      expect(await button("Send message").isEnabled()).toBe(true);
      await picker.click();
      await button("Beta").click();
      await selected("Beta");
      await button("Send message").click();
      await page
        .getByText("Freehand --model fh-beta acp", { exact: true })
        .waitFor();
      await page.reload();
      await selected("Beta");
      await button("Review access").waitFor();
      await input.fill("Confirm again");
      expect(await button("Send message").isDisabled()).toBe(true);
      await button("Review access").click();
      await button("Enable Freehand").click();
      await full.waitFor();
      await selected("Beta");
      // Reconnecting clears both the grant and the cached catalog. Even
      // when discovery fails, the CLI can still use its configured model.
      await Bun.write(`${path}.offline`, "1");
      await core.call("binaries.bind", {
        plugin: id,
        binary: "freehand",
        path,
      });
      await button("Review access").waitFor();
      await picker.click();
      await button("Provider default").click();
      await button("Enable Freehand").click();
      await selected("Freehand");
      await button("Send message").click();
      await page.getByText("Freehand acp", { exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await core.stop();
    }
  },
  45000,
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
      // when opened and should never rely on a grant from the composer.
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
