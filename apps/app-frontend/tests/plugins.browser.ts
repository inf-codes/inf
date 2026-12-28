import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import { official } from "@inf.codes/plugins";
import { chromium, type Page } from "playwright-core";
import catalogRu from "../../../plugins/plugins/locales/ru.json";

async function openCatalog(page: Page, community = false) {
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
  await page.addInitScript((community) => {
    const status: Record<string, string> = {
      "chat-list": "enabled",
      "slot-catalog": "disabled",
      "slot-overlay": "disabled",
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
                  marketplace: community ? "inf-community" : "team",
                  source: community
                    ? "https://github.com/example/demo"
                    : `https://example.org/${"long".repeat(64)}.json`,
                  category: community ? "Tools" : "Инструменты",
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
  }, community);
  await page.goto(appOrigin);
  await page.locator("[data-chat-composer] textarea").fill("Keep my draft");
  await page.getByRole("button", { name: "Плагины", exact: true }).tap();
  await page.getByRole("searchbox").waitFor();
}

test("a phone can inspect an approved community repository without downloading a catalog", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    page.setDefaultTimeout(4000);
    const external: string[] = [];
    page.on("request", (request) => {
      if (request.url().startsWith("https://") && request.url() !== appOrigin)
        external.push(request.url());
    });
    await openCatalog(page, true);
    const tools = page.getByRole("region", {
      name: "Инструменты",
      exact: true,
    });
    const author = tools.getByRole("link", { name: "example", exact: true });
    const repo = "https://github.com/example/demo";
    expect(await author.getAttribute("href")).toBe(repo);
    await tools.getByRole("button", { name: "Подробнее о плагине Demo" }).tap();
    const main = page.getByRole("main");
    const link = main.getByRole("link", { name: "Исходный код", exact: true });
    expect(await link.getAttribute("href")).toBe(repo);
    expect(await link.getAttribute("target")).toBe("_blank");
    expect(await main.getByRole("note").count()).toBe(0);
    expect(await main.evaluate((el) => el.scrollWidth === el.clientWidth)).toBe(
      true,
    );
    expect(await page.getByRole("dialog").count()).toBe(0);
    expect(external).toEqual([]);
    if (process.env.INF_PLUGIN_SCREENSHOTS)
      await page.screenshot({
        path: `${process.env.INF_PLUGIN_SCREENSHOTS}/mobile-community.png`,
        animations: "disabled",
      });
  } finally {
    await browser.close();
  }
}, 15000);

test("slot tools are independent and inspect the live UI without losing the draft", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      hasTouch: true,
      viewport: { width: 1100, height: 760 },
    });
    page.setDefaultTimeout(4000);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (name: string) => {
            document.body.dataset.copied = name;
          },
        },
      });
    });
    await openCatalog(page);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const overlay = page.locator("[data-slot-highlights]");
    const boundaries = page.locator("[data-inf-slot]");
    const labels = overlay.locator("text");
    const catalog = "Каталог слотов";
    const highlight = "Подсветка слотов";
    const toggle = async (name: string) => {
      await page.getByRole("searchbox").fill(name);
      await page.getByRole("switch", { name }).tap();
    };
    expect(await boundaries.count()).toBe(0);
    await toggle(highlight);
    await labels.filter({ hasText: "page.plugins" }).waitFor();
    expect(await button(catalog).count()).toBe(0);
    await toggle(catalog);
    await button("Назад").tap();
    await labels.filter({ hasText: "chats.widgets" }).waitFor();
    expect(await labels.allTextContents()).toContain("chat-composer.actions");
    expect(await labels.allTextContents()).not.toContain("page.plugins");
    expect(
      await overlay.evaluate((el) => getComputedStyle(el).pointerEvents),
    ).toBe("none");
    await page.setViewportSize({ width: 320, height: 568 });
    await button("Чаты").tap();
    await labels.filter({ hasText: "primarySidebar" }).waitFor();
    expect(await labels.allTextContents()).not.toContain("editor.content");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Закрыть", exact: true })
      .tap();
    await labels.filter({ hasText: "editor.content" }).waitFor();
    await button(highlight).tap();
    await overlay.waitFor({ state: "detached" });
    await button(catalog).tap();
    const dialog = page.getByRole("dialog");
    const names = dialog.locator("code");
    await dialog.waitFor();
    expect(await names.allTextContents()).toContain("page.settings");
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await button("Для плагинов").tap();
    expect(await names.allTextContents()).not.toContain("chat-renderer.blocks");
    await button("В окне").tap();
    expect(await names.allTextContents()).not.toContain("page.settings");
    await dialog.getByRole("searchbox").fill("chats.widgets");
    expect(await names.allTextContents()).toEqual(["chats.widgets"]);
    await button("Скопировать chats.widgets").tap();
    expect(await page.locator("body").getAttribute("data-copied")).toBe(
      "chats.widgets",
    );
    await button("Закрыть").tap();
    await button("Плагины").tap();
    await toggle(highlight);
    await toggle(catalog);
    await boundaries.first().waitFor({ state: "detached" });
    await button("Назад").tap();
    expect(
      await page.locator("[data-chat-composer] textarea").inputValue(),
    ).toBe("Keep my draft");
  } finally {
    await browser.close();
  }
}, 20000);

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
    expect(
      await page.getByRole("link", { name: "Предложить плагин" }).count(),
    ).toBe(0);
    expect(await layout()).toBe(1);
    expect(await fits()).toBe(true);
    await toggle.tap();
    expect(page.url()).toEndWith("#/plugins");
    await page.getByRole("switch", { name: sidebar, checked: false }).waitFor();
    await details(sidebar).tap();
    await main.getByRole("heading", { name: "Как пользоваться" }).waitFor();
    expect(page.url()).toEndWith("#/plugins/chat-list");
    expect(await toggle.isChecked()).toBe(false);
    await toggle.tap();
    await main.getByText("Включён", { exact: true }).waitFor();
    await main
      .getByRole("button", { name: catalogRu.showAll, exact: true })
      .tap();
    await details("Голосовой ввод").tap();
    expect(await main.getByRole("switch").count()).toBe(0);
    expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
    await button("Вкладки плагинов").tap();
    await page.getByRole("menuitem", { name: sidebar }).tap();
    await button(`Закрыть вкладку "${sidebar}"`).tap();
    expect(page.url()).toEndWith("#/plugins/voice");
    await button("Назад").tap();
    await main
      .getByRole("region", { name: "Система", exact: true })
      .getByRole("button", { name: "Показать все" })
      .tap();
    await details("Чаты").scrollIntoViewIfNeeded();
    const position = await main.evaluate((el) => el.scrollTop);
    expect(position).toBeGreaterThan(0);
    await details("Чаты").tap();
    expect(
      await main
        .getByRole("link", { name: "Исходный код" })
        .getAttribute("href"),
    ).toBe("https://github.com/inf-codes/inf/tree/main/plugins/chats");
    expect(await main.getByRole("note").count()).toBe(0);
    const gallery = main.getByRole("region", { name: "Скриншоты" });
    const shots = gallery.getByRole("img");
    await shots.last().waitFor();
    expect(await shots.count()).toBe(2);
    await shots.evaluateAll((images) =>
      Promise.all(images.map((el) => (el as HTMLImageElement).decode())),
    );
    expect(await shots.first().getAttribute("src")).toStartWith(
      "data:image/webp",
    );
    expect(await fits()).toBe(true);
    if (process.env.INF_PLUGIN_SCREENSHOTS)
      await page.screenshot({
        path: `${process.env.INF_PLUGIN_SCREENSHOTS}/mobile.png`,
        animations: "disabled",
      });
    const first = gallery.getByRole("button").first();
    await first.tap();
    const viewer = main.getByRole("figure");
    await viewer.getByRole("img", { name: /на компьютере/ }).waitFor();
    const pageFilter = () =>
      main.getByRole("article").evaluate((el) => getComputedStyle(el).filter);
    expect(await pageFilter()).toContain("blur(");
    expect(await pageFilter()).toContain("brightness(0.7)");
    await viewer
      .locator("img")
      .evaluate((img: HTMLImageElement) => img.decode());
    await viewer
      .getByRole("button", { name: "Увеличить изображение", disabled: false })
      .waitFor();
    expect(await page.getByRole("dialog").count()).toBe(0);
    expect(
      await page.locator('[data-slot="dialog-overlay"], [inert]').count(),
    ).toBe(0);
    expect(
      await viewer.getByRole("button", { name: "Разметить" }).count(),
    ).toBe(0);
    const touch = await page.context().newCDPSession(page);
    const swipe = async (dx = -102, dy = 0) => {
      const y = await viewer.locator("img").evaluate((el) => {
        const box = el.getBoundingClientRect();
        return Math.round(box.top + box.height / 2);
      });
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: 210, y }],
      });
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: 210 + dx, y: y + dy }],
      });
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
    };
    // A vertical swipe on the fitted image still scrolls the plugin page.
    const before = await main.evaluate((el) => el.scrollTop);
    const top = await viewer.evaluate((el) => el.getBoundingClientRect().top);
    await swipe(0, -70);
    await page.waitForFunction(
      (start) =>
        (document.querySelector("figure")?.closest("main")?.scrollTop ?? 0) >
        start,
      before,
    );
    expect(
      await viewer.evaluate((el) => el.getBoundingClientRect().top),
    ).toBeCloseTo(top, 0);
    await viewer.getByRole("img", { name: /на компьютере/ }).waitFor();
    await main.evaluate((el, scrollTop) => el.scrollTo(0, scrollTop), before);
    await swipe();
    await viewer.getByRole("img", { name: /на телефоне/ }).waitFor();
    await button("Предыдущий скриншот").tap();
    await viewer.getByRole("img", { name: /на компьютере/ }).waitFor();
    await button("Следующий скриншот").tap();
    await viewer.getByRole("img", { name: /на телефоне/ }).waitFor();
    await button("Увеличить изображение").tap();
    await swipe();
    await touch.detach();
    await viewer.getByRole("img", { name: /на телефоне/ }).waitFor();
    await button("Вписать в экран").tap();
    const picture = await viewer.locator("img").boundingBox();
    const close = await button("Закрыть изображение").boundingBox();
    expect(close?.y).toBeGreaterThan(
      (picture?.y ?? 0) + (picture?.height ?? 0),
    );
    expect(
      await viewer.evaluate((el) => el.scrollWidth === el.clientWidth),
    ).toBe(true);
    if (process.env.INF_PLUGIN_SCREENSHOTS)
      await page.screenshot({
        path: `${process.env.INF_PLUGIN_SCREENSHOTS}/floating-narrow.png`,
        animations: "disabled",
      });
    await page.keyboard.press("ArrowLeft");
    await viewer.getByRole("img", { name: /на компьютере/ }).waitFor();
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "detached" });
    expect(await pageFilter()).toBe("none");
    expect(await first.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    expect(page.url()).toEndWith("#/plugins/chats");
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
    const tools = official.filter(
      (entry) => entry.listing?.category === "Инструменты",
    );
    expect(await main.getByRole("listitem").count()).toBe(tools.length + 1);
    expect(await details("Demo").count()).toBe(1);
    await button("Сортировка").click();
    await page
      .getByRole("menuitemradio", { name: "По названию от Я до А" })
      .click();
    await button("Категория · Инструменты").click();
    await page
      .getByRole("menuitemcheckbox", { name: "Только установленные" })
      .click();
    await button("Показать все").waitFor();
    expect(await main.getByRole("listitem").count()).toBe(tools.length);
    expect(await details("Demo").count()).toBe(0);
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
