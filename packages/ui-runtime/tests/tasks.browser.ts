import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("settings, task pages and an independent chat action share a real Core", async () => {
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
    await button("Settings").click();
    const settings = page.getByRole("main", { name: "Settings" });
    await settings.getByRole("button", { name: "Tasks" }).click();
    await settings.getByLabel("Default priority").selectOption("high");
    await settings.getByRole("button", { name: "General" }).click();
    await settings.getByRole("button", { name: "Tasks" }).click();
    expect(await settings.getByLabel("Default priority").inputValue()).toBe(
      "high",
    );
    await button("Save changes").click();
    await settings.getByText("Saved", { exact: true }).waitFor();
    await shot("task-settings");
    await button("Close settings").click();
    const create = async (title: string) => {
      await button("Create task").click();
      const dialog = page.getByRole("dialog", { name: "Create task" });
      await dialog.getByLabel("Task title").fill(title);
      await dialog.getByRole("button", { name: "Create task" }).click();
    };
    await create("Review workbench");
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
    await button("Plugins").click();
    const toggle = (name: string) =>
      page.getByRole("switch", { name, exact: true });
    await toggle("Disable inf.task-button").click();
    await toggle("Disable inf.tasks-view").click();
    await button("Close plugins").click();
    expect(await button("Create task").count()).toBe(0);
    expect(await button("Tasks").count()).toBe(0);
    await button("Plugins").click();
    await toggle("Enable inf.task-button").click();
    await button("Close plugins").click();
    await create("No duplicate after navigation failure");
    await page.getByText("Enable Tasks to open the task.").waitFor();
    await button("Open task").click();
    await button("Done").click();
    const tasks = await core.plugin("inf.tasks", "list", {});
    expect(
      tasks.items.filter(
        (item: { title: string }) =>
          item.title === "No duplicate after navigation failure",
      ),
    ).toHaveLength(1);
    await button("Plugins").click();
    await toggle("Enable inf.tasks-view").click();
    await button("Close plugins").click();
    expect(await message.inputValue()).toBe("Keep this draft");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.locator("aside").waitFor({ state: "hidden" });
    expect(await page.locator("aside").isVisible()).toBe(false);
    await create("Review mobile navigation");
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
