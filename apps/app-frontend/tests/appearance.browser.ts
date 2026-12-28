import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import { chromium } from "playwright-core";
import { desktop, openFixture } from "./fixtures/automations";

for (const mobile of [false, true]) {
  test.skipIf(!mobile && !desktop)(
    `settings pages keep their navigation, scroll and focus on ${mobile ? "phone" : "desktop"}`,
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      try {
        const page = await browser.newPage({
          viewport: mobile
            ? { width: 320, height: 568 }
            : { width: 1120, height: 740 },
          hasTouch: mobile,
          isMobile: mobile,
        });
        page.setDefaultTimeout(4000);
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await openFixture(page, mobile, true);
        const nav = page.getByRole("navigation", { name: "Раздел настроек" });
        const settings = page
          .locator(".workspace-rail")
          .getByRole("button", { name: "Настройки", exact: true });
        const back = page.getByRole("button", { name: "Назад", exact: true });
        const rows = nav.getByRole("button");
        await settings.click();
        await nav.waitFor();
        const names = await rows.allTextContents();
        const priority = ["Оформление", "Чаты", "Голосовой ввод"];
        expect(names).toContain("Управление Inf");
        const dialog = page.locator(
          '[role="dialog"],[role="alertdialog"],[data-slot="sheet-overlay"],[data-slot="dialog-overlay"]',
        );
        const sequence = [
          ...priority,
          ...names.filter((name) => !priority.includes(name)),
          "Чаты",
        ];
        for (const [i, name] of sequence.entries()) {
          const row = nav.getByRole("button", { name, exact: true });
          await row.scrollIntoViewIfNeeded();
          const top = await nav.evaluate((el) => el.scrollTop);
          const key = await row.getAttribute("data-page");
          if (i % 2) await row.press("Enter");
          else if (mobile) await row.tap();
          else await row.click();
          await page.getByRole("main", { name, exact: true }).waitFor();
          expect(new URL(page.url()).hash).toBe(`#/settings/${key}`);
          expect(await dialog.count()).toBe(0);
          if (!mobile) {
            expect(
              await nav.locator('[aria-current="page"]').allTextContents(),
            ).toEqual([name]);
            continue;
          }
          expect(await nav.isVisible()).toBe(false);
          await page
            .getByRole("heading", { name, level: 2, exact: true })
            .and(page.locator(":focus"))
            .waitFor();
          if (i % 2) await page.keyboard.press("Escape");
          else await back.tap();
          await row.and(page.locator(":focus")).waitFor();
          expect(await nav.evaluate((el) => el.scrollTop)).toBe(top);
        }
        if (mobile) {
          const client = await page.context().newCDPSession(page);
          await client.send("Page.setFontSizes", {
            fontSizes: { standard: 32 },
          });
          await nav.getByRole("button", { name: "Голосовой ввод" }).tap();
          const tabs = page.getByRole("tab");
          await tabs.first().waitFor();
          expect(await tabs.count()).toBe(3);
          for (const tab of await tabs.all()) {
            await tab.scrollIntoViewIfNeeded();
            expect(
              await tab.evaluate((el) => {
                const r = el.getBoundingClientRect();
                return (
                  r.height >= 44 &&
                  el.scrollWidth <= el.clientWidth &&
                  el.contains(
                    document.elementFromPoint(
                      r.x + r.width / 2,
                      r.y + r.height / 2,
                    ),
                  )
                );
              }),
            ).toBe(true);
          }
          await page.goBack();
          await nav.waitFor();
          await back.tap();
          await page.waitForURL((url) => !url.hash || url.hash === "#/");
        }
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    30000,
  );
}

test("system appearance follows changes and motion never overrides an OS request", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      colorScheme: "light",
      reducedMotion: "no-preference",
    });
    page.setDefaultTimeout(4000);
    await openFixture(page, true, true);
    await page.goto(`${appOrigin}#/settings/settings/appearance`);
    const theme = page.getByRole("switch", { name: "Системная тема" });
    const motion = page.getByRole("switch", { name: "Снизить движение" });
    const root = page.locator("html");
    await theme.tap();
    await page.locator('html[data-theme="light"]').waitFor();
    await page.emulateMedia({ colorScheme: "dark" });
    await page.locator('html[data-theme="dark"]').waitFor();
    await motion.tap();
    await page.reload();
    await page.locator("html[data-reduced-motion]").waitFor();
    expect(await motion.isChecked()).toBe(true);
    expect(await theme.isChecked()).toBe(true);
    await page.getByRole("button", { name: "OLED" }).tap();
    expect(await theme.isChecked()).toBe(false);
    await page.emulateMedia({ colorScheme: "light" });
    await motion.tap();
    expect(await root.getAttribute("data-theme")).toBe("oled");
    expect(await root.getAttribute("data-reduced-motion")).toBeNull();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator("html[data-reduced-motion]").waitFor();
    expect(await motion.isChecked()).toBe(true);
    expect(await motion.isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Назад", exact: true }).tap();
    await page
      .getByRole("navigation", { name: "Раздел настроек" })
      .getByRole("button", { name: "Чаты", exact: true })
      .tap();
    const card = page.getByRole("main").locator(".ui-reveal");
    const transitions = () =>
      card.evaluate((el) => ({
        duration: getComputedStyle(el).transitionDuration,
        running: el.getAnimations({ subtree: true }).length,
      }));
    expect(await transitions()).toEqual({ duration: "0s", running: 0 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.locator("html:not([data-reduced-motion])").waitFor();
    // Changing the preference should enable future entrances, not replay
    // transitions for an already visible page.
    expect(await transitions()).toEqual({ duration: "0.165s", running: 0 });
  } finally {
    await browser.close();
  }
}, 15000);

test("settings keep local choices, keyboard focus and compact controls across layouts", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      reducedMotion: "reduce",
      hasTouch: true,
      isMobile: true,
    });
    page.setDefaultTimeout(4000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const html = (require("../dist-mobile/page.js") as string)
      .replace(channelMarker, "appearance")
      .replace(localeMarker, "ru");
    await page.route("**/*", (route) =>
      route.request().url() === appOrigin
        ? route.fulfill({ contentType: "text/html", body: html })
        : route.abort(),
    );
    await page.addInitScript(() => {
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage = JSON.parse(raw);
          if (message.type === "ready")
            window.__infReceive?.({
              type: "view",
              view: { local: null, nodes: {} },
            });
        },
      };
    });
    await page.goto(`${appOrigin}#/settings`);
    const main = page.getByRole("main");
    const rail = page.locator(".workspace-rail");
    const devices = rail.getByRole("button", { name: "Inf Devices" });
    const settings = rail.getByRole("button", { name: /Настройки|Settings/ });
    const language = main.getByRole("combobox", {
      name: /Язык интерфейса|Interface language/,
    });
    const section = page.getByRole("navigation", {
      name: /Раздел настроек|Settings section/,
    });
    const chooseSection = async (name: string) => {
      if (!(await section.isVisible()))
        await page.getByRole("button", { name: /^(Назад|Back)$/ }).tap();
      await section.getByRole("button", { name, exact: true }).tap();
    };
    await section.getByText("Inf Devices").waitFor();
    expect(await devices.count()).toBe(0);
    expect(await settings.getAttribute("aria-pressed")).toBe("true");
    await chooseSection("Оформление");
    await settings.tap();
    await section.getByText("Inf Devices").waitFor();
    await chooseSection("Оформление");
    await page.waitForURL("**/#/settings/settings/appearance");
    const reduced = main.getByRole("switch", { name: "Снизить движение" });
    expect(await reduced.isChecked()).toBe(true);
    expect(await reduced.isDisabled()).toBe(true);
    await language.getByText("Авто").waitFor();
    await language.tap();
    await page.getByRole("option", { name: "Русский" }).tap();
    await page.getByRole("listbox").waitFor({ state: "detached" });
    const russian = language.getByText("Русский");
    await russian.waitFor();
    for (const [width, height] of [
      [320, 568],
      [867, 669],
    ]) {
      await page.setViewportSize({ width, height });
      expect(
        await russian.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    }
    await page.setViewportSize({ width: 320, height: 568 });
    await language.press("Enter");
    await page
      .getByRole("option", { name: "Русский", selected: true })
      .and(page.locator(":focus"))
      .waitFor();
    await page.keyboard.press("ArrowDown");
    await page
      .getByRole("option", { name: "English" })
      .and(page.locator(":focus"))
      .waitFor();
    await page.keyboard.press("Enter");
    await main.getByText("Interface language").waitFor();
    await language.and(page.locator(":focus")).waitFor();
    for (const [label, theme] of [
      ["Light", "light"],
      ["Dark", "dark"],
      ["OLED", "oled"],
    ]) {
      await main.getByRole("button", { name: label, exact: true }).tap();
      expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
      const icon = await settings.locator("svg[data-icon]").evaluate((svg) => {
        const [back, front] = Array.from(svg.children, (path) =>
          getComputedStyle(path),
        );
        return {
          color: getComputedStyle(svg).color,
          fill: back.fill,
          opacity: Number(back.opacity),
          foreground: front.fill,
        };
      });
      expect(icon.fill).toBe(icon.color);
      expect(icon.foreground).toBe(icon.color);
      expect(icon.opacity).toBeGreaterThan(0);
      expect(icon.opacity).toBeLessThan(1);
      expect(
        await main.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      expect(
        await main
          .locator(".ui-reveal")
          .evaluate((el) => getComputedStyle(el).animationName),
      ).toBe("none");
    }
    await chooseSection("Chats");
    const confirm = main.getByRole("switch", {
      name: "Ask before deleting a chat",
    });
    await confirm.tap();
    expect(await confirm.isChecked()).toBe(false);
    await page.setViewportSize({ width: 980, height: 720 });
    await page.reload();
    await confirm.waitFor();
    expect(await confirm.isChecked()).toBe(false);
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    await language.getByText("English").waitFor();
    expect(await page.locator("html").getAttribute("data-theme")).toBe("oled");
    await language.click();
    await page.getByRole("option", { name: "Auto" }).click();
    await language.getByText("Авто").waitFor();
    expect(await devices.count()).toBe(0);
    await page.keyboard.press("Control+Shift+D");
    await page.waitForURL("**/#/settings/devices/machines");
    await page.getByRole("button", { name: "Оформление", exact: true }).click();
    await page.keyboard.press("Control+,");
    await page.waitForURL("**/#/settings/devices/machines");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);
