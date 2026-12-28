import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium } from "playwright-core";

test("the packaged phone edits its own identity and its computer using stable IDs", async () => {
  const html: string = require("../dist-mobile/page.js");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      isMobile: true,
      hasTouch: true,
      locale: "ru",
    });
    page.setDefaultTimeout(4500);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", (route) =>
      route.request().url() === appOrigin
        ? route.fulfill({
            contentType: "text/html",
            body: html
              .replace(channelMarker, "display")
              .replace(localeMarker, "ru"),
          })
        : route.abort(),
    );
    await page.addInitScript(() => {
      let revision = 0;
      let online = true;
      let platform = "macOS";
      let computer: Json = { name: "Домашний Mac", icon: "laptop" };
      let phone: Json = {};
      const publish = () =>
        window.__infReceive?.({
          type: "view",
          view: {
            local: null,
            phoneId: "mobile",
            nodes: {
              desktop: {
                online,
                snapshot: {
                  revision: ++revision,
                  plugins: {
                    node: { platform, arch: "arm64" },
                    window: {},
                    chats: [],
                    devices: { computer, phones: { mobile: phone } },
                  },
                },
              },
            },
          },
        });
      window.addEventListener("test-online", () => {
        online = !online;
        publish();
      });
      window.addEventListener("test-platform", () => {
        platform = "Linux";
        publish();
      });
      window.addEventListener("test-change", () => {
        computer = { name: "Студия", icon: "house" };
        publish();
      });
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage = JSON.parse(raw);
          if (message.type === "ready") publish();
          if (message.type !== "dispatch") return;
          const { id, action, target } = message;
          if (action.plugin !== "devices") {
            window.__infReceive?.({
              type: "response",
              id,
              result: { Ok: action.action === "ping" ? { id: target } : null },
            });
            return;
          }
          if (target !== "desktop" || !online)
            throw Error("Unexpected destination");
          if (action.action === "ownPhone") phone = action.payload ?? null;
          else if (action.action === "profile")
            computer = action.payload ?? null;
          else throw Error("Unexpected operation");
          document.body.dataset.last = JSON.stringify({ target, action });
          publish();
          window.__infReceive?.({ type: "response", id, result: { Ok: null } });
        },
      };
    });
    await page.goto(`${appOrigin}#/settings/devices/machines`);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const name = dialog.getByRole("textbox", { name: "Название" });
    const write = async () =>
      JSON.parse(
        (await page.locator("body").getAttribute("data-last")) ?? "null",
      );
    const fits = () =>
      dialog.evaluate((el) => el.scrollWidth <= el.clientWidth);
    await button("Изменить Домашний Mac · desktop").waitFor();
    await page.getByText(/macOS · arm64/).waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("test-platform")));
    await page.getByText(/Linux · arm64/).waitFor();
    expect(await button("Подключить телефон").count()).toBe(0);
    expect(await button("Отозвать доступ").count()).toBe(0);
    await button("Изменить mobile").tap();
    await name.fill("Мой iPhone");
    await dialog.locator('label[title="Облако"]').tap();
    expect(await dialog.getByRole("radio").count()).toBe(12);
    expect(await fits()).toBe(true);
    await button("Сохранить").tap();
    await button("Изменить Мой iPhone · mobile").waitFor();
    expect(await write()).toEqual({
      target: "desktop",
      action: {
        plugin: "devices",
        action: "ownPhone",
        payload: { name: "Мой iPhone", icon: "cloud" },
      },
    });
    await page.setViewportSize({ width: 390, height: 760 });
    await button("Изменить Домашний Mac · desktop").tap();
    await name.fill("Мой Mac");
    await page.evaluate(() => window.dispatchEvent(new Event("test-change")));
    await dialog.getByText(/Настройки уже изменились/).waitFor();
    expect(await button("Сохранить").isDisabled()).toBe(true);
    await button("Отмена").tap();
    await button("Изменить Студия · desktop").tap();
    await name.fill("Рабочий Mac");
    await dialog.locator('label[title="Ноутбук"]').tap();
    expect(await fits()).toBe(true);
    await button("Сохранить").tap();
    await button("Изменить Рабочий Mac · desktop").waitFor();
    expect(await write()).toEqual({
      target: "desktop",
      action: {
        plugin: "devices",
        action: "profile",
        payload: { name: "Рабочий Mac", icon: "laptop" },
      },
    });
    await page.evaluate(() => window.dispatchEvent(new Event("test-online")));
    await page.getByText("Не в сети", { exact: true }).first().waitFor();
    expect(await button("Изменить Мой iPhone · mobile").isDisabled()).toBe(
      true,
    );
    expect(await button("Изменить Рабочий Mac · desktop").isDisabled()).toBe(
      true,
    );
    await page.evaluate(() => window.dispatchEvent(new Event("test-online")));
    await button("Изменить Мой iPhone · mobile").tap();
    await button("Сбросить").tap();
    await button("Сохранить").tap();
    await button("Изменить mobile").waitFor();
    expect((await write()).action.payload).toEqual({ name: "", icon: null });
    await page.evaluate(() => {
      location.hash = "/";
    });
    const computer = page.getByRole("combobox", {
      name: "Компьютер · Рабочий Mac в сети",
    });
    await computer.waitFor();
    await computer.locator("svg[data-icon=laptop]").waitFor();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 25000);
