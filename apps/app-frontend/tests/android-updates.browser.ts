import { expect, test } from "bun:test";
import {
  type AndroidUpdate,
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import { chromium } from "playwright-core";

test("the packaged phone shows download size, progress, system permission and install without desktop commands", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      locale: "ru",
      viewport: { width: 320, height: 680 },
      isMobile: true,
      hasTouch: true,
    });
    const errors: string[] = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => errors.push(e.message));
    const documentSource: string = require("../dist-mobile/page.js");
    await page.route("**/*", (request) =>
      request.request().url() === appOrigin
        ? request.fulfill({
            contentType: "text/html",
            body: documentSource
              .replace(channelMarker, "updates")
              .replace(localeMarker, "ru"),
          })
        : request.abort(),
    );
    await page.addInitScript(() => {
      const commands: unknown[] = [];
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage & { channel: string } = JSON.parse(raw);
          if (message.channel !== "updates") throw Error("Unexpected channel");
          if (message.type === "ready") {
            window.__infReceive?.({
              type: "view",
              view: { local: null, nodes: {} },
            });
          }
          if (message.type === "update") {
            commands.push(message.command);
            document.body.dataset.commands = JSON.stringify(commands);
          }
          if (message.type === "dispatch")
            throw Error("Unexpected remote action");
        },
      };
    });
    await page.goto(appOrigin + "#/settings/settings/general");
    const panel = page.getByRole("region", { name: "Обновления приложения" });
    await page.getByText(/Проверять обновления можно/).waitFor();
    expect(await panel.count()).toBe(0);
    const version = "0.1.1";
    const show = (
      next: Pick<AndroidUpdate, "status"> & Partial<AndroidUpdate>,
    ) =>
      page.evaluate(
        (state) => window.__infReceive?.({ type: "update", state }),
        {
          current: "0.1.0",
          ready: null,
          automatic: true,
          ...next,
        },
      );
    const check = panel.getByRole("button", { name: "Проверить обновления" });
    const fits = () =>
      panel.evaluate((element) => {
        const { left, right } = element.getBoundingClientRect();
        return Array.from(element.querySelectorAll("button,label,h4,p")).every(
          (control) => {
            const bounds = control.getBoundingClientRect();
            return (
              bounds.left >= left - 1 &&
              bounds.right <= right + 1 &&
              bounds.right <= innerWidth
            );
          },
        );
      });
    await show({ status: "current" });
    await panel.getByText("inf.codes 0.1.0").waitFor();
    await panel.getByRole("switch", { name: /безлимитной сети/ }).click();
    await check.click();
    await show({
      status: "available",
      available: version,
      size: 63.5 * 1024 * 1024,
    });
    await panel.getByText(/Доступна версия/).waitFor();
    expect(await page.getByText(/Доступна версия/).count()).toBe(1);
    expect(await fits()).toBeTrue();
    await panel.getByRole("button", { name: "Скачать (64 МБ)" }).click();
    await show({ status: "progress", percent: 45 });
    await panel.getByText(/45%/).waitFor();
    expect(await check.isDisabled()).toBeTrue();
    await show({ status: "signatureFailed" });
    await panel.getByText(/Установка заблокирована/).waitFor();
    expect(
      await panel.getByRole("button", { name: "Установить" }).count(),
    ).toBe(0);
    await show({ status: "ready", ready: version });
    const install = panel.getByRole("button", {
      name: "Установить",
      exact: true,
    });
    await install.waitFor();
    expect(await page.getByText(/готова к установке/).count()).toBe(1);
    await page.evaluate(() => {
      location.hash = "#/settings/settings/appearance";
    });
    await panel.waitFor({ state: "hidden" });
    await page
      .getByRole("button", { name: "Версия 0.1.1 готова к установке" })
      .click();
    await install.waitFor();
    expect(
      await panel
        .getByRole("link", { name: "Что нового" })
        .getAttribute("href"),
    ).toBe("https://github.com/inf-codes/inf/releases/tag/v0.1.1");
    await install.click();
    await show({ status: "permission", ready: version });
    const settings = panel.getByRole("button", {
      name: "Открыть настройки Android",
    });
    await settings.waitFor();
    expect(await fits()).toBeTrue();
    await settings.click();
    await show({ status: "ready", ready: version });
    await install.click();
    const commands = await page.locator("body").getAttribute("data-commands");
    expect(JSON.parse(commands ?? "[]")).toEqual([
      { operation: "automatic", enabled: false },
      { operation: "check" },
      { operation: "download", version },
      { operation: "install", version },
      { operation: "settings", version },
      { operation: "install", version },
    ]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30_000);
