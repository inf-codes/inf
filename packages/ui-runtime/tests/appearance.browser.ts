import { expect, test } from "bun:test";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

test("appearance and syntax choices survive navigation, media changes and reload", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  async function checkSample(label: string) {
    // The highlighter sets a palette-specific background on the pre. Padding
    // and border must live on this very surface, including in mixed themes.
    const sample = page
      .locator("pre[style*='background-color']")
      .filter({ hasText: "function greet" });
    await sample.waitFor();
    await sample.scrollIntoViewIfNeeded();
    const geometry = await sample.evaluate((element) => {
      const css = getComputedStyle(element);
      return [
        css.borderTopWidth,
        css.borderRadius,
        css.paddingLeft,
        css.paddingRight,
        css.paddingTop,
        css.paddingBottom,
        element.scrollWidth <= element.clientWidth,
      ];
    });
    const inset = label === "mobile-light" ? "12px" : "16px";
    expect(geometry).toEqual([
      "1px",
      "12px",
      inset,
      inset,
      "12px",
      "12px",
      true,
    ]);
    if (process.env.INF_UI_EVIDENCE)
      await sample.locator("..").screenshot({
        path: [home, `syntax-${label}.png`].join("/"),
        animations: "disabled",
      });
  }
  try {
    await core.open();
    await connect(page, core.call);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("Settings").waitFor();
    expect(
      await page.evaluate(async () => {
        await document.fonts.ready;
        const body = getComputedStyle(document.body);
        const list = document.createElement("ul");
        document.body.append(list);
        const styles = getComputedStyle(list);
        return [
          body.fontFamily.includes("Geist Variable"),
          (await document.fonts.load('13px "Geist Variable"', "Чаты Chats"))
            .length > 0,
          styles.listStyleType,
          styles.margin,
          styles.padding,
        ];
      }),
    ).toEqual([true, true, "none", "0px", "0px"]);
    await page.keyboard.press("ControlOrMeta+Comma");
    await button("Appearance").click();
    expect(await page.getByText("More themes", { exact: true }).count()).toBe(
      0,
    );
    expect(await button("Purple").count()).toBe(0);
    expect(await button("Red").count()).toBe(0);
    await page.waitForTimeout(330);
    if (process.env.INF_UI_EVIDENCE)
      console.log("Settings appearance evidence", home);
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: [home, "appearance.png"].join("/"),
        animations: "disabled",
      });
    await checkSample("auto");
    await button("OLED").click();
    await page
      .getByLabel("Syntax highlighting", { exact: true })
      .filter({ visible: true })
      .last()
      .click();
    await page.getByRole("option", { name: "Dracula" }).click();
    await page.emulateMedia({ colorScheme: "light" });
    await page
      .locator('html.dark[data-theme="oled"][data-code-theme="dracula"]')
      .waitFor();
    await checkSample("dracula");
    await button("Close settings").click();
    await page.reload();
    await button("Settings").click();
    await button("Appearance").click();
    expect(await button("OLED").getAttribute("aria-pressed")).toBe("true");
    await page.getByText("Dracula", { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: [home, "phone.png"].join("/"),
        animations: "disabled",
      });
    await button("Follow system").click();
    await page
      .getByLabel("Syntax highlighting", { exact: true })
      .filter({ visible: true })
      .last()
      .click();
    await page.getByRole("option", { name: "Match app theme" }).click();
    await page
      .locator("html:not(.dark,[data-theme],[data-code-theme])")
      .waitFor();
    await checkSample("mobile-light");
    expect(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue("--background"),
      ),
    ).toBe("");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);

test("custom palettes can be previewed, saved, edited, copied and removed", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const name = dialog.getByLabel("Theme name", { exact: true });
  const field = (role: string) =>
    dialog.getByLabel(`${role} hex`, { exact: true });
  const variable = (key: string) =>
    page.evaluate(
      (key) => document.documentElement.style.getPropertyValue(key),
      key,
    );
  const shot = async (label: string) => {
    if (!process.env.INF_UI_EVIDENCE) return;
    const path = `${home}/${label}.png`;
    await page.screenshot({ path, animations: "disabled" });
    console.log("Custom theme screenshot", path);
  };
  const manage = async (action: string) => {
    await button("Manage Черника").click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  try {
    await core.open();
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await connect(page, core.call);
    await button("Settings").click();
    await button("Appearance").click();
    await button("New theme").click();
    await dialog.getByRole("button", { name: "Dark", exact: true }).click();
    await name.fill("Черника");
    await field("Background").fill("#1e172c");
    await field("Sidebar").fill("#181224");
    await field("Canvas").fill("#261c37");
    await field("Selection").fill("#503769");
    await field("Primary").fill("url(test)");
    expect(await button("Save theme").isDisabled()).toBe(true);
    await field("Primary").fill("#dbbdff");
    expect(
      await dialog
        .locator("[data-theme-preview]")
        .evaluate((el) => getComputedStyle(el).getPropertyValue("--primary")),
    ).toBe("#dbbdff");
    expect(await variable("--primary")).toBe("");
    await shot("theme-editor");
    await field("Border").fill("#513864");
    expect(await field("Separator").inputValue()).toBe("#513864");
    await field("Separator").fill("#412c50");
    await button("Save theme").click();
    await dialog.waitFor({ state: "hidden" });
    await page.locator("html.dark[data-custom-frame]").waitFor();
    expect(await variable("--separator")).toBe("#412c50");
    expect(await variable("--background")).toBe("#1e172c");
    await page.reload();
    await page.locator("html.dark[data-custom-frame]").waitFor();
    await button("Settings").click();
    await button("Appearance").click();
    expect(await button("Черника").getAttribute("aria-pressed")).toBe("true");
    await shot("my-themes");
    await manage("Edit");
    await field("Background").fill("#222233");
    await button("Cancel").click();
    await dialog.waitFor({ state: "hidden" });
    expect(await variable("--background")).toBe("#1e172c");
    await manage("Edit");
    await field("Background").fill("#292735");
    await button("Separator custom color").click();
    await button("Save theme").click();
    await dialog.waitFor({ state: "hidden" });
    expect(await variable("--separator")).toBe("#513864");
    expect(await variable("--background")).toBe("#292735");
    await manage("Duplicate");
    expect(await field("Background").inputValue()).toBe("#292735");
    await name.fill("Черника");
    await button("Save theme").click();
    await dialog
      .getByText("You already have a theme with this name.")
      .waitFor();
    await name.fill("Копия");
    await button("Save theme").click();
    await dialog.waitFor({ state: "hidden" });
    expect(await button("Копия").getAttribute("aria-pressed")).toBe("true");
    await button("Черника").click();
    await manage("Remove");
    await button("Remove theme").click();
    await dialog.waitFor({ state: "hidden" });
    expect(await button("Черника").count()).toBe(0);
    expect(await button("Копия").count()).toBe(1);
    expect(await variable("--background")).toBe("");
    await page
      .locator("html:not(.dark,[data-custom-frame],[data-theme])")
      .waitFor();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 45000);

test("the embedded phone can edit its palette without a connected computer", async () => {
  const { home, browser, page, errors, connect } = await mobileHarness();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  try {
    await page.setViewportSize({ width: 320, height: 680 });
    await connect(async (method) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "desktop", role: "node", online: false }],
        };
      if (method === "updates.info") return null;
      throw Error("offline");
    });
    await page.getByText("Connecting to your computer…").waitFor();
    expect(await button("Close devices").count()).toBe(0);
    await button("Settings").tap();
    await page
      .getByLabel("Settings section", { exact: true })
      .filter({ visible: true })
      .last()
      .tap();
    await page.getByRole("option", { name: "Appearance" }).tap();
    await button("New theme").tap();
    const dialog = page.getByRole("dialog", { name: "New theme" });
    const name = dialog.getByLabel("Theme name", { exact: true });
    await name.fill("Night sky");
    // A programmatic fill scrolls even a touch-locked WebView. Use Chrome's
    // touch pipeline on the folded Duo and then with the keyboard taking space.
    await page.setViewportSize({ width: 444, height: 665 });
    await page.evaluate(() =>
      window.__infLayout?.({
        edge: "right",
        inset: 70,
        top: 120,
        bottom: 20,
        width: 48,
        offset: 12,
      }),
    );
    const pane = dialog.locator("[data-theme-scroll]");
    const touch = await page.context().newCDPSession(page);
    async function swipeUp() {
      const { x, y, height, before } = await pane.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return {
          x: rect.x + rect.width * 0.25,
          y: rect.y,
          height: rect.height,
          before: el.scrollTop,
        };
      });
      expect(height).toBeGreaterThan(100);
      // A fling can swallow the next tap even after scrollTop has changed.
      const settled = pane.evaluate(
        (el) =>
          new Promise<void>((resolve) => {
            el.addEventListener("scrollend", () => resolve(), { once: true });
          }),
      );
      for (let step = 0; step <= 10; step++) {
        await touch.send("Input.dispatchTouchEvent", {
          type: step ? "touchMove" : "touchStart",
          touchPoints: [{ x, y: y + height * (0.9 - step * 0.07) }],
        });
      }
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await page.waitForFunction(
        (before) =>
          (document.querySelector("[data-theme-scroll]")?.scrollTop ?? 0) >
          before + 30,
        before,
      );
      await settled;
    }
    await swipeUp();
    await name.tap();
    await page.setViewportSize({ width: 444, height: 220 });
    await page.waitForFunction(() => {
      const input = document
        .querySelector('input[aria-label="Theme name"]:focus')
        ?.getBoundingClientRect();
      const pane = document
        .querySelector("[data-theme-scroll]")
        ?.getBoundingClientRect();
      return (
        input && pane && input.top >= pane.top && input.bottom <= pane.bottom
      );
    });
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: `${home}/theme-editor-short.png`,
        animations: "disabled",
      });
    await swipeUp();
    await touch.detach();
    await page.evaluate(() => window.__infLayout?.({ edge: "none" }));
    await page.setViewportSize({ width: 320, height: 680 });
    await dialog.getByLabel("Primary hex", { exact: true }).fill("#85cbff");
    expect(
      await dialog.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.getBoundingClientRect().width <= innerWidth,
      ),
    ).toBe(true);
    if (process.env.INF_UI_EVIDENCE) {
      await page.screenshot({
        path: `${home}/theme-editor-mobile.png`,
        animations: "disabled",
      });
      console.log("Phone theme screenshot", home);
    }
    await button("Save theme").tap();
    await page.locator("html.dark[data-custom-frame]").waitFor();
    await page.reload();
    await page.locator("html.dark[data-custom-frame]").waitFor();
    expect(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue("--primary"),
      ),
    ).toBe("#85cbff");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
