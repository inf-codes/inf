import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import { chromium } from "playwright-core";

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
    const section = main.getByRole("combobox", {
      name: /Раздел настроек|Settings section/,
    });
    const chooseSection = async (name: string) => {
      await section.tap();
      await page.getByRole("option", { name, exact: true }).tap();
    };
    await section.getByText("Inf Devices").waitFor();
    expect(await devices.count()).toBe(0);
    expect(await settings.getAttribute("aria-pressed")).toBe("true");
    await chooseSection("Оформление");
    await settings.tap();
    await section.getByText("Inf Devices").waitFor();
    await chooseSection("Оформление");
    await page.waitForURL("**/#/settings/settings/appearance");
    expect(await main.getByRole("switch").count()).toBe(0);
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
