import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("Automations manages plugin-created tasks without a chat header action", async () => {
  const { home, browser, errors, connect } = await desktopHarness();
  const core = start();
  try {
    const { chat } = await core.open("Review the project");
    const page = browser.pages()[0];
    await connect(page, core.call);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    const shot = (name: string) =>
      process.env.INF_UI_EVIDENCE &&
      page.screenshot({
        path: join(home, `${name}.png`),
        animations: "disabled",
      });
    await message.fill("Keep this draft");
    await button("Automations").click();
    expect(await button("Preferences").count()).toBe(0);
    await button("Active").click();
    await button("Default priority").click();
    await button("Normal").waitFor();
    await shot("task-settings");
    await button("High").click();
    await expect
      .poll(
        async () => (await core.plugin("inf.tasks", "preferences")).priority,
      )
      .toBe("high");
    await button("Archive").click();
    await button("Active").click();
    await button("Default priority").click();
    await expect
      .poll(() => button("High").getAttribute("aria-pressed"))
      .toBe("true");
    await page.keyboard.press("Escape");
    await button("Jobs").click();
    await button("Ask in chat").click();
    await expect
      .poll(() => message.evaluate((el) => document.activeElement === el))
      .toBe(true);
    expect(await message.inputValue()).toBe("Keep this draft");
    await button("Automations").click();
    await button("Close Automations").click();
    const openTask = async (title: string) => {
      expect(await button("Create task").count()).toBe(0);
      await core.plugin("inf.tasks", "create", {
        chatId: chat.id,
        title,
        operationId: crypto.randomUUID(),
      });
      await button("Automations").click();
      await button("Active").click();
      await page.getByRole("button", { name: new RegExp(title) }).click();
    };
    await openTask("Review workbench");
    const details = page.getByRole("region", { name: "Task details" });
    await details.getByText("Review workbench").waitFor();
    await details.getByText("high", { exact: true }).waitFor();
    await shot("task-detail");
    await button("Archive task").click();
    await page.getByText("No active tasks").waitFor();
    await button("Archive").click();
    await page.getByRole("button", { name: /Review workbench/ }).click();
    await button("Restore task").click();
    await page.getByText("No archived tasks").waitFor();
    await button("Active").click();
    await page.getByRole("button", { name: /Review workbench/ }).waitFor();
    for (let i = 0; i < 11; i++)
      await core.plugin("inf.tasks", "create", {
        chatId: chat.id,
        title: `External task ${i}`,
      });
    await page.getByText("External task 10", { exact: true }).waitFor();
    await page
      .getByRole("combobox", { name: "Filter by chat" })
      .selectOption(chat.id);
    await button("Next").click();
    await page.getByRole("button", { name: /Review workbench/ }).click();
    await button("Back").click();
    expect(
      await page.getByRole("combobox", { name: "Filter by chat" }).inputValue(),
    ).toBe(chat.id);
    expect(await button("Previous").isEnabled()).toBe(true);
    await button("Previous").click();
    await page.getByText("External task 10", { exact: true }).waitFor();
    await shot("task-list");
    await button("Close Automations").click();
    await button("Plugins").click();
    const toggle = (name: string) =>
      page.getByRole("switch", { name, exact: true });
    await toggle("Disable inf.tasks-view").click();
    await button("Close plugins").click();
    expect(await button("Create task").count()).toBe(0);
    expect(await button("Automations").count()).toBe(0);
    await button("Plugins").click();
    await toggle("Enable inf.tasks-view").click();
    await button("Close plugins").click();
    expect(await message.inputValue()).toBe("Keep this draft");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.locator("aside").waitFor({ state: "hidden" });
    expect(await page.locator("aside").isVisible()).toBe(false);
    await openTask("Review mobile navigation");
    await details.getByText("Review mobile navigation").waitFor();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth === innerWidth,
      ),
    ).toBe(true);
    await shot("task-mobile");
    await page.keyboard.press("Escape");
    await page.locator("aside").waitFor({ state: "hidden" });
    expect(await page.locator("aside").isVisible()).toBe(false);
    expect(errors).toEqual([]);
    if (process.env.INF_UI_EVIDENCE)
      console.log("Task browser screenshots", home);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
