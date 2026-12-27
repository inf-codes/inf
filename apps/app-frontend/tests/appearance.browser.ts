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
    const language = main.getByRole("radiogroup");
    const choice = (name: string) => language.getByRole("radio", { name });
    const chooseSection = async (name: string) => {
      await main.getByRole("combobox").tap();
      await page.getByRole("option", { name, exact: true }).tap();
    };
    await main.getByRole("combobox").getByText("Inf Devices").waitFor();
    await chooseSection("Оформление");
    await page.waitForURL("**/#/settings/settings/appearance");
    expect(await main.getByRole("switch").count()).toBe(0);
    await choice("Авто").waitFor();
    expect(await choice("Авто").isChecked()).toBe(true);
    await choice("Авто").press("ArrowRight");
    expect(await choice("Русский").isChecked()).toBe(true);
    await choice("Русский").press("ArrowRight");
    await main.getByText("Interface language").waitFor();
    expect(
      await choice("English").evaluate((el) => el === document.activeElement),
    ).toBe(true);
    for (const [label, theme] of [
      ["Light", "light"],
      ["Dark", "dark"],
      ["OLED", "oled"],
    ]) {
      await main.getByRole("button", { name: label, exact: true }).tap();
      expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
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
    await choice("English").waitFor();
    expect(await choice("English").isChecked()).toBe(true);
    expect(await page.locator("html").getAttribute("data-theme")).toBe("oled");
    await page.keyboard.press("Control+,");
    await page.waitForURL("**/#/settings/devices/machines");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 15000);
