import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import { chromium, type Page } from "playwright-core";

async function openCatalog(page: Page) {
  const html: string = require("../dist-mobile/page.js");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({
          contentType: "text/html",
          body: html
            .replace(channelMarker, "plugins")
            .replace(localeMarker, "ru"),
        })
      : route.abort(),
  );
  await page.addInitScript(() => {
    const status: Record<string, string> = {
      "chat-list": "enabled",
      terminal: "enabled",
      demo: "available",
    };
    const writes: string[] = [];
    let online = true;
    let revision = 0;
    function publish() {
      revision++;
      const entries = Object.fromEntries(
        Object.entries(status).map(([id, status]) => {
          const external = id === "demo";
          return [
            id,
            {
              manifest: {
                id,
                title: external ? "Demo" : id,
                version: "2.0.1",
                slot: null,
                methods: ["current"],
                calls: ["node.ping"],
                api: 1,
              },
              ...(external && {
                listing: {
                  marketplace: "team",
                  source: `https://example.org/${"long".repeat(64)}.json`,
                  category: "Инструменты",
                  description: "Данные о компьютере",
                  tags: ["machine"],
                },
              }),
              required: false,
              digest: external ? "a".repeat(64) : null,
              writer: "mac",
              revision,
              status,
            },
          ];
        }),
      );
      window.__infReceive?.({
        type: "view",
        view: {
          local: null,
          nodes: {
            mac: {
              online,
              snapshot: {
                revision,
                plugins: {
                  chats: [],
                  plugins: entries,
                  terminal: { revision: 0, count: 0 },
                },
              },
            },
          },
        },
      });
    }
    window.addEventListener("fixture-toggle-network", () => {
      online = !online;
      publish();
    });
    window.ReactNativeWebView = {
      postMessage(raw) {
        const message: PageMessage = JSON.parse(raw);
        if (message.type === "ready") return publish();
        if (message.type !== "dispatch") return;
        const { target, action, id } = message;
        if (action.plugin === "plugins") {
          const key = (action.payload as { id: string }).id;
          writes.push(`${target}.${action.action}.${key}`);
          document.body.dataset.pluginWrites = JSON.stringify(writes);
          status[key] =
            action.action === "uninstall"
              ? "available"
              : action.action === "disable"
                ? "disabled"
                : "enabled";
          publish();
        }
        window.__infReceive?.({ type: "response", id, result: { Ok: null } });
      },
    };
  });
  await page.goto(appOrigin);
  await page.locator("[data-chat-composer] textarea").fill("Keep my draft");
  await page.getByRole("button", { name: "Плагины", exact: true }).tap();
  await page.getByRole("searchbox").waitFor();
}

test("the terminal switch removes and restores the panel below the draft", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ hasTouch: true });
    page.setDefaultTimeout(4000);
    await openCatalog(page);
    const panel = page.locator("[data-terminal]");
    const draft = page.locator("[data-chat-composer] textarea");
    const toggle = page.getByRole("switch", { name: "Терминал" });
    for (const enabled of [false, true]) {
      await page.getByRole("searchbox").fill("terminal");
      expect(await toggle.isChecked()).toBe(!enabled);
      await toggle.tap();
      await page
        .locator(`[role="switch"][aria-checked="${enabled}"]:visible`)
        .waitFor();
      await page.getByRole("button", { name: "Назад", exact: true }).tap();
      await draft.waitFor();
      expect(await draft.inputValue()).toBe("Keep my draft");
      expect(await panel.count()).toBe(enabled ? 1 : 0);
      if (!enabled)
        await page.getByRole("button", { name: "Плагины", exact: true }).tap();
    }
  } finally {
    await browser.close();
  }
}, 15000);

test("the catalog and plugin tabs retain the draft, search and scroll across layouts", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      hasTouch: true,
      isMobile: true,
    });
    page.setDefaultTimeout(4000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const main = page.getByRole("main");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const details = (name: string) => button(`Подробнее о плагине ${name}`);
    const search = page.getByRole("searchbox");
    const layout = () =>
      main
        .getByRole("list")
        .first()
        .evaluate(
          (el) => getComputedStyle(el).gridTemplateColumns.split(" ").length,
        );
    const fits = () => main.evaluate((el) => el.scrollWidth === el.clientWidth);
    const sidebar = "Боковая панель чатов";
    const toggle = page.getByRole("switch", { name: sidebar });

    await openCatalog(page);
    expect(await button("Установить из папки").count()).toBe(0);
    expect(await layout()).toBe(1);
    expect(await fits()).toBe(true);
    await toggle.tap();
    expect(page.url()).toEndWith("#/plugins");
    await page
      .locator('[role="switch"][aria-checked="false"]:visible')
      .waitFor();
    await details(sidebar).tap();
    await main.getByRole("heading", { name: "Как пользоваться" }).waitFor();
    expect(page.url()).toEndWith("#/plugins/chat-list");
    expect(await toggle.isChecked()).toBe(false);
    await toggle.tap();
    await main.getByText("Включён", { exact: true }).waitFor();
    await details("Голосовой ввод").tap();
    expect(await main.getByRole("switch").count()).toBe(0);
    expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
    await button("Вкладки плагинов").tap();
    await page.getByRole("menuitem", { name: sidebar }).tap();
    await button(`Закрыть вкладку "${sidebar}"`).tap();
    expect(page.url()).toEndWith("#/plugins/voice");
    await button("Назад").tap();
    await main
      .getByRole("region", { name: "Компоненты приложения" })
      .getByRole("button", { name: "Показать все" })
      .tap();
    await details("Чаты").scrollIntoViewIfNeeded();
    const position = await main.evaluate((el) => el.scrollTop);
    expect(position).toBeGreaterThan(0);
    await details("Чаты").tap();
    await page.keyboard.press("Escape");
    await search.waitFor();
    expect(await main.evaluate((el) => el.scrollTop)).toBe(position);
    expect(
      await details("Чаты").evaluate((el) => el === document.activeElement),
    ).toBe(true);
    await details("Чаты").tap();
    await button("Система").tap();
    await search.waitFor();
    expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
    await button("Категория · Система").tap();
    await page.getByRole("menuitemradio", { name: "Все категории" }).tap();

    await page.setViewportSize({ width: 810, height: 740 });
    expect(await layout()).toBe(2);
    await page.setViewportSize({ width: 1080, height: 740 });
    expect(await layout()).toBe(3);
    await search.fill("terminal");
    await details("Терминал").click();
    await page.goBack();
    expect(await search.inputValue()).toBe("terminal");
    await page.goForward();
    await button("Инструменты").click();
    await search.waitFor();
    expect(await search.inputValue()).toBe("");
    expect(await main.getByRole("listitem").count()).toBe(2);
    await button("Сортировка").click();
    await page
      .getByRole("menuitemradio", { name: "По названию от Я до А" })
      .click();
    await button("Категория · Инструменты").click();
    await page
      .getByRole("menuitemcheckbox", { name: "Только установленные" })
      .click();
    await button("Показать все").waitFor();
    expect(await main.getByRole("listitem").count()).toBe(1);
    await search.fill("missing");
    await button("Сбросить фильтры").click();
    await search.fill("machine");
    await details("Demo").click();
    await page.setViewportSize({ width: 320, height: 568 });
    await main.getByText("node.ping").waitFor();
    expect(await main.getByText("Обзор").count()).toBe(0);
    expect(await fits()).toBe(true);
    const network = () =>
      page.evaluate(() =>
        window.dispatchEvent(new Event("fixture-toggle-network")),
      );
    await network();
    await main.getByText("Нет связи").waitFor();
    expect(await button("Установить Demo").isDisabled()).toBe(true);
    await network();
    await button("Установить Demo").tap();
    const uninstall = async () => {
      await button("Действия с плагином Demo").tap();
      await page.getByRole("menuitem", { name: "Удалить" }).tap();
      await page.getByRole("dialog").waitFor();
    };
    await uninstall();
    await button("Отмена").tap();
    await uninstall();
    await button("Удалить").tap();
    await button("Установить Demo").waitFor();
    expect(await page.locator("body").getAttribute("data-plugin-writes")).toBe(
      JSON.stringify([
        "mac.disable.chat-list",
        "mac.enable.chat-list",
        "mac.install.demo",
        "mac.uninstall.demo",
      ]),
    );
    await page.keyboard.press("Control+Shift+P");
    await search.waitFor();
    expect(await search.inputValue()).toBe("machine");
    await button("Назад").tap();
    expect(
      await page.locator("[data-chat-composer] textarea").inputValue(),
    ).toBe("Keep my draft");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
