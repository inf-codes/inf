import { expect, test } from "bun:test";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("settings keep primary pages first and hide empty Extensions on both layouts", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const nav = page.getByRole("navigation", { name: "Settings pages" });
  const picker = page.getByRole("combobox", { name: "Settings section" });
  try {
    // Inf Control normally sorts ahead of the required Voice input page.
    const enabled = new Set([
      "inf.settings",
      "inf.providers",
      "inf.inf-control",
    ]);
    await connect(page, async (method, params) => {
      const result = await core.call(method, params);
      if (method === "views.list") {
        for (const view of result.views) {
          if (!view.required && !enabled.has(view.id)) view.enabled = false;
        }
      }
      return result;
    });
    await button("Settings").click();
    await nav.getByRole("button", { name: "Inf Control" }).waitFor();
    const primary = [
      "Inf Devices",
      "Providers",
      "General",
      "Appearance",
      "Voice input",
      "Computer Use",
    ];
    const rows = nav.locator("button, h2");
    expect(await rows.allTextContents()).toEqual([
      ...primary,
      "Extensions",
      "Inf Control",
    ]);
    await button("Inf Devices").click();
    await button("Settings").click();
    expect(await button("Providers").getAttribute("aria-current")).toBe("page");

    await page.setViewportSize({ width: 320, height: 680 });
    await picker.click();
    const group = page.getByRole("group", { name: "Extensions" });
    await group.waitFor();
    expect(await group.getByRole("option").allTextContents()).toEqual([
      "Inf Control",
    ]);
    await group.getByRole("option", { name: "Inf Control" }).click();
    await picker.filter({ hasText: "Inf Control" }).waitFor();
    await core.call("views.enable", { id: "inf.inf-control", enabled: false });
    await picker.filter({ hasText: "Providers" }).waitFor();
    await picker.click();
    await page.getByRole("option", { name: "General" }).waitFor();
    expect(await page.getByRole("option").allTextContents()).toEqual(primary);
    expect(await group.count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1100, height: 760 });
    await nav.waitFor();
    expect(await rows.allTextContents()).toEqual(primary);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
