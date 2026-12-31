import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  legacyIntro,
  legacyLine,
  legacyPrompt,
  setupThemes,
  themes,
} from "../../../apps/core/tests/theme-fixture";
import { palette } from "../../../plugins/theme-assist/palette";
import { desktopHarness } from "./browser";

test("saved Codex replies show a passive palette without replaying a tool", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const { core, send, query } = await setupThemes();
  const page = browser.pages()[0];
  const card = page.getByRole("article", { name: "Theme proposal" });
  try {
    await send(legacyPrompt);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await connect(page, core.call);
    await card.getByText("Supabase Графит").waitFor();
    expect(await page.getByText(legacyIntro).isVisible()).toBe(true);
    expect(await page.locator("body").innerText()).not.toContain(
      "PROPOSE_THEME",
    );
    expect(await query()).toEqual([]);
    expect(
      await page.evaluate(() => localStorage.getItem("inf.codes.customThemes")),
    ).toBeNull();
    if (process.env.INF_UI_EVIDENCE) {
      const path = join(home, "legacy-theme.png");
      await page.screenshot({ path, animations: "disabled" });
      console.log("Legacy theme screenshot", path);
    }
    await card.getByRole("button", { name: "Install theme" }).click();
    await card.getByRole("button", { name: "Apply theme" }).waitFor();
    expect(await page.locator("html[data-custom-frame]").count()).toBe(0);
    await card.getByRole("button", { name: "Apply theme" }).click();
    await page.reload();
    await card.getByText("Applied").waitFor();
    expect(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue("--primary"),
      ),
    ).toBe("#3ecf8e");
    expect(await query()).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);

test("pasted, fenced and invalid theme examples remain ordinary messages", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const { core, send, query } = await setupThemes();
  const page = browser.pages()[0];
  try {
    for (const prompt of [legacyLine, "literal example", "invalid palette"])
      await send(prompt);
    await connect(page, core.call);
    await page.getByText("url(example)", { exact: false }).first().waitFor();
    expect(
      await page.getByRole("article", { name: "Theme proposal" }).count(),
    ).toBe(0);
    expect(
      (await page.locator("body").innerText()).match(/PROPOSE_THEME/g),
    ).toHaveLength(3);
    expect(await query()).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);

test("chat theme proposals preview, install, apply and dismiss locally", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const { core, send, query } = await setupThemes();
  const page = browser.pages()[0];
  const card = page.getByRole("article", { name: "Theme proposal" });
  const button = (name: string) =>
    card.getByRole("button", { name, exact: true });
  const install = button("Install theme");
  const apply = button("Apply theme");
  const applied = card.getByRole("status");
  const preview = card.locator("[data-theme-preview]");
  const local = () =>
    page.evaluate(() => ({
      library: JSON.parse(
        localStorage.getItem("inf.codes.customThemes") ?? "[]",
      ),
      selected: localStorage.getItem("inf.codes.theme"),
      custom: document.documentElement.hasAttribute("data-custom-frame"),
      primary: document.documentElement.style.getPropertyValue("--primary"),
    }));
  async function shot(label: string) {
    if (!process.env.INF_UI_EVIDENCE) return;
    const path = join(home, `theme-proposal-${label}.png`);
    await page.screenshot({ path, animations: "disabled" });
    console.log("Theme proposal screenshot", path);
  }
  try {
    await send("themes");
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await connect(page, core.call);
    await card.getByText(themes[0].name).waitFor();
    expect(await card.count()).toBe(1);
    expect(await preview.getAttribute("data-theme-preview")).toBe("dark");
    const initial = await local();
    expect(initial.library).toEqual([]);
    expect(initial.custom).toBe(false);
    await shot("desktop");
    await button("Next theme").click();
    await card.getByText(themes[1].name).waitFor();
    expect(await preview.getAttribute("data-theme-preview")).toBe("light");
    expect(await local()).toEqual(initial);
    await button("Previous theme").click();
    await card.getByText(themes[0].name).waitFor();
    await page.evaluate(() => {
      const previous = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "inf.codes.customThemes") {
          Storage.prototype.setItem = previous;
          throw new DOMException("Test quota", "QuotaExceededError");
        }
        previous.call(this, key, value);
      };
    });
    await install.click();
    await card.getByRole("alert").waitFor();
    expect(await local()).toEqual(initial);
    await install.click();
    await apply.waitFor();
    const saved = await local();
    expect(saved.library).toHaveLength(1);
    expect(saved.library[0]).toMatchObject(themes[0]);
    expect(saved.selected).toBe(initial.selected);
    expect(saved.custom).toBe(false);
    await page.setViewportSize({ width: 320, height: 680 });
    await page.reload();
    await apply.waitFor();
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await shot("phone");
    await apply.click();
    await applied.waitFor();
    await page.locator("html[data-custom-frame]").waitFor();
    const active = await local();
    expect(active.selected).toBe(saved.library[0].id);
    expect(active.primary).toBe(
      palette(themes[0].colors).variables["--primary"],
    );
    await shot("applied");
    await button("Dismiss theme proposals").click();
    await card.waitFor({ state: "hidden" });
    expect(await query()).toHaveLength(2);
    // New replies can suggest a dismissed palette. The previous stack stays
    // hidden and a matching installed theme does not create another copy.
    await page.reload();
    await page.locator("html[data-custom-frame]").waitFor();
    await send("fallback");
    await applied.waitFor();
    expect(await button("Next theme").count()).toBe(0);
    expect(await install.count()).toBe(0);
    expect(await local()).toEqual(active);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 45000);

test("installing a same-name palette preserves the original and works after suggestions are disabled", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const { core, send } = await setupThemes();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const appearance = async () => {
    await button("Settings").click();
    await button("Appearance").click();
  };
  const title = themes[0].name;
  const copy = `${title} (2)`;
  try {
    await connect(page, core.call);
    await appearance();
    await button("New theme").click();
    await page.getByLabel("Theme name", { exact: true }).fill(title);
    await page.getByLabel("Background hex", { exact: true }).fill("#102030");
    await button("Save theme").click();
    await button("Close settings").click();
    await send("themes");
    await button("Install theme").click();
    await button("Apply theme").waitFor();
    await page.reload();
    await button("Apply theme").click();
    await page
      .getByRole("article", { name: "Theme proposal" })
      .getByText("Applied")
      .waitFor();
    await core.call("plugins.enable", {
      id: "inf.theme-assist",
      enabled: false,
    });
    await page
      .getByRole("article", { name: "Theme proposal" })
      .waitFor({ state: "detached" });
    await appearance();
    expect(await button(copy).getAttribute("aria-pressed")).toBe("true");
    await button(title).click();
    expect(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue("--background"),
      ),
    ).toBe("#102030");
    await button(copy).click();
    expect(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue("--background"),
      ),
    ).toBe(themes[0].colors.background);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
