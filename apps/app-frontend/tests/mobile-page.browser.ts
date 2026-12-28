import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { phosphorLicense } from "@inf.codes/ui/lib/icon-license";
import { chromium, type Locator } from "playwright-core";
import { revealChatActions } from "./fixtures/toolbar";

test("packaged app documents include third-party notices after minification", async () => {
  const mobile: string = require("../dist-mobile/page.js");
  const desktop = Bun.file(new URL("../dist/index.html", import.meta.url));
  const notices = await Bun.file(
    new URL("../../../plugins/latex/THIRD_PARTY_NOTICES.md", import.meta.url),
  ).text();
  const pages = [mobile];
  if (await desktop.exists()) pages.push(await desktop.text());
  for (const page of pages) {
    expect(page).toContain(phosphorLicense);
    expect(page).toContain(notices);
  }
});

// Use the exact document Expo embeds. Serving dist-mobile/index.html would
// exercise Vite's normal chunks instead and miss failures in the inline copy.
test("the packaged mobile composer can open commands, resize and send", async () => {
  const pageSource: string = require("../dist-mobile/page.js");
  const html = pageSource
    .replace(channelMarker, "smoke")
    .replace(localeMarker, "en");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 760 },
      isMobile: true,
      hasTouch: true,
    });
    page.setDefaultTimeout(4000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.route("**/*", (route) => {
      if (route.request().url() === appOrigin)
        return route.fulfill({ contentType: "text/html", body: html });
      return route.abort();
    });
    await page.addInitScript(() => {
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage & { channel: string } = JSON.parse(raw);
          if (message.channel !== "smoke") throw Error("Unexpected channel");
          if (message.type === "ready") {
            window.__infReceive?.({
              type: "view",
              view: {
                local: null,
                nodes: {
                  mac: {
                    online: true,
                    snapshot: { revision: 1, plugins: { chats: [] } },
                  },
                },
              },
            });
          } else if (message.type === "dispatch") {
            const { id, action, target } = message;
            const create =
              action.plugin === "chats" && action.action === "create";
            const send = action.plugin === "chats" && action.action === "send";
            if (send)
              document.body.dataset.sent = JSON.stringify({
                target,
                payload: action.payload,
              });
            window.__infReceive?.({
              type: "response",
              id,
              result: {
                Ok: create
                  ? { id: "test" }
                  : send
                    ? { id: 1, text: "Hello!" }
                    : null,
              },
            });
          }
        },
      };
    });
    await page.goto(appOrigin);
    const mascot = page.locator('.empty-chat [data-mascot="idle"]');
    await mascot.waitFor();
    const look = async (x: number, direction: number) => {
      await page.mouse.move(x, 120);
      await page.waitForFunction((sign) => {
        const eyes = document.querySelector(".inf-gaze");
        if (!eyes) return false;
        const offset = new DOMMatrix(getComputedStyle(eyes).transform).m41;
        return Math.sign(offset) === sign;
      }, direction);
    };
    await look(16, -1);
    await look(370, 1);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await look(16, 0);
    expect(
      await mascot.evaluate((el) => el.getAnimations({ subtree: true }).length),
    ).toBe(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const composer = page.locator("[data-chat-composer]");
    const input = composer.locator("textarea");
    await input.fill("Hello ");
    expect(errors).toEqual([]);
    await input.press("/");
    expect(errors).toEqual([]);
    await composer.getByRole("listbox").waitFor();
    await input.press("Escape");
    await page.setViewportSize({ width: 951, height: 669 });
    expect(await input.inputValue()).toBe("Hello /");
    await input.fill("Hello!");
    await composer.locator('button[type="submit"]').click();
    await page.locator("body[data-sent]").waitFor({ state: "attached" });
    expect(
      JSON.parse(
        (await page.locator("body").getAttribute("data-sent")) ?? "null",
      ),
    ).toEqual({
      target: "mac",
      payload: { id: "test", text: "Hello!" },
    });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

test.each(["messages", "details"])(
  "the reply keeps commands between messages with delayed %s and after reopening",
  async (slow) => {
    const html = (require("../dist-mobile/page.js") as string)
      .replace(channelMarker, "timeline")
      .replace(localeMarker, "ru");
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({
        viewport: { width: 1100, height: 760 },
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(4000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/*", (route) =>
        route.request().url() === appOrigin
          ? route.fulfill({ contentType: "text/html", body: html })
          : route.abort(),
      );
      await page.clock.install();
      await page.addInitScript((slow) => {
        const now = Date.now();
        const first = "Проверю рабочую папку 🔎";
        const second = "Теперь запущу тесты.";
        const liveText = `${first}${second}Жду результат.`;
        const text = `${liveText} Готово.`;
        const a = { offset: first.length, order: 1 };
        const b = { offset: first.length + second.length, order: 5 };
        const agents = ["Альфа", "Бета", "Гамма"].map((name, i) => ({
          id: `agent-${i + 1}`,
          name,
          task: `Проверка ${name}`,
          position: { offset: first.length, order: i + 2 },
          status: "running",
        }));
        const command = { kind: "command", status: "completed" };
        const activities = [
          { ...command, id: "a", text: "pwd", position: a },
          { ...command, id: "b", text: "bun test", position: b },
          { kind: "output", id: "a", text: "workspace", position: a },
        ];
        const turn = {
          id: "t",
          provider: "codex",
          status: "completed",
          tools: [
            {
              id: "web",
              name: "https://example.test/brand-assets",
              status: "completed",
              position: { offset: text.length, order: 6 },
            },
          ],
          subagents: agents.map((agent) => ({ ...agent, status: "completed" })),
        };
        const archived = sessionStorage.getItem("saved") === "yes";
        let phase = archived ? 3 : 0;
        const check = { id: "b", text: "bun test", position: b };
        let startedAt = now;
        let output = "Подготовка";
        let streamed = "";
        let revision = 0;
        function publish() {
          const chats = [
            {
              id: "1",
              title: "Проверка",
              updatedAt: now,
              messageCount: phase >= 2 ? 2 : 1,
            },
          ];
          const live = {
            ...turn,
            status: "running",
            text: phase ? liveText : first + streamed,
            activities: phase
              ? [activities[0], { ...check, kind: "command" }, activities[2]]
              : activities.slice(0, 1),
            tools: phase
              ? [{ id: "b", name: "Shell", position: b, status: "in_progress" }]
              : [],
            runningCommands: phase ? [{ ...check, startedAt, output }] : [],
            subagents: phase ? [...agents].reverse() : [],
          };
          const turns: Json = archived ? {} : { "1": phase >= 2 ? turn : live };
          window.__infReceive?.({
            type: "view",
            view: {
              local: null,
              nodes: {
                mac: {
                  online: true,
                  snapshot: {
                    revision: ++revision,
                    plugins: {
                      chats,
                      browser: {},
                      providers: { items: [], turns },
                    },
                  },
                },
              },
            },
          });
        }
        window.addEventListener("advance", () => {
          phase++;
          if (phase === 1) startedAt = Date.now();
          if (phase === 2) sessionStorage.setItem("saved", "yes");
          publish();
        });
        window.addEventListener("output", () => {
          output = "Подготовка\nПроверено 12 файлов\n";
          publish();
        });
        window.addEventListener("fragment", () => {
          streamed += " шаг";
          publish();
        });
        window.ReactNativeWebView = {
          postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") return publish();
            if (message.type !== "dispatch") return;
            const { id, action } = message;
            const reply = (Ok: Json) => {
              const finish = () =>
                window.__infReceive?.({ type: "response", id, result: { Ok } });
              if (phase === 2 && action.action === slow) {
                window.addEventListener("release", finish, { once: true });
                document.body.dataset.pending = "true";
                return;
              }
              finish();
              if (
                phase === 2 &&
                ["messages", "details"].includes(action.action)
              )
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => {
                    document.body.dataset.received = action.action;
                  }),
                );
            };
            if (action.action === "messages") {
              const messages = [
                {
                  id: 1,
                  createdAt: now,
                  turnId: "t",
                  text: "Проверь проект",
                  role: "user",
                },
              ];
              if (phase >= 2)
                messages.push({
                  id: 2,
                  createdAt: now,
                  turnId: "t",
                  text,
                  role: "assistant",
                });
              reply({ messages, hasMore: false });
            } else if (action.action === "details") {
              reply({ ...turn, activities });
            } else reply(null);
          },
        };
      }, slow);
      await page.goto(appOrigin);
      const open = () =>
        page
          .locator(".workspace-sidebar")
          .getByText("Проверка", { exact: true })
          .click();
      const main = page.locator("main");
      const advance = (name = "advance") =>
        page.evaluate((event) => window.dispatchEvent(new Event(event)), name);
      const ordered = async (saved: boolean) => {
        const rows = [
          main.getByText("Проверю рабочую папку 🔎", { exact: true }),
          main.getByRole("button", { name: /pwd/ }),
          ...["Альфа", "Бета", "Гамма"].map((name) =>
            main.getByRole("button", {
              name: new RegExp(`Запущен подагент.*${name}`),
            }),
          ),
          main.getByText("Теперь запущу тесты.", { exact: true }),
          main.getByRole("button", { name: /bun test/ }),
          main.getByText(saved ? "Жду результат. Готово." : "Жду результат.", {
            exact: true,
          }),
        ];
        const top = await Promise.all(
          rows.map(async (row) => {
            await row.waitFor();
            return (await row.boundingBox())?.y;
          }),
        );
        for (let i = 1; i < top.length; i++)
          expect(top[i]).toBeGreaterThan(top[i - 1] ?? Infinity);
      };
      await open();
      await page.locator('header [data-mascot="coding"]').waitFor();
      const input = main.locator("[data-chat-composer] textarea");
      await input.fill("Keep my draft");
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const compact = slow === "messages";
      if (compact) await page.setViewportSize({ width: 390, height: 760 });
      else await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.evaluate(() => {
        document.addEventListener("transitionrun", (event) => {
          if (
            event.target instanceof HTMLElement &&
            event.target.dataset.slot === "dialog-content" &&
            event.propertyName === "opacity"
          )
            event.target.dataset.entered = "true";
        });
      });
      if (compact) {
        await page.setViewportSize({ width: 320, height: 660 });
        const tools = button("Действия чата");
        await tools.waitFor();
        await page.evaluate(() => document.fonts.ready);
        const title = page.locator("header h1");
        expect(await title.innerText()).toBe("Проверка");
        expect(
          await title.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              el.scrollHeight <= el.clientHeight + 1,
          ),
        ).toBe(true);
        await tools.focus();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Tab");
        expect(
          await page
            .getByRole("group", { name: "Действия чата" })
            .evaluate((el) => el.contains(document.activeElement)),
        ).toBe(true);
        await page.keyboard.press("Escape");
        expect(
          await tools.evaluate((el) => el === document.activeElement),
        ).toBe(true);
        expect(await tools.getAttribute("aria-expanded")).toBe("false");
      }
      await revealChatActions(page);
      await page
        .locator("header")
        .getByRole("button", {
          name: "Переименовать чат",
        })
        .click();
      const dialog = page.locator('[data-slot="dialog-content"]');
      await dialog.locator("input:focus").waitFor();
      if (compact) {
        expect(await dialog.getAttribute("data-entered")).toBeNull();
        expect(
          await dialog.evaluate((node) => getComputedStyle(node).opacity),
        ).toBe("1");
      } else {
        await page
          .locator('[data-slot="dialog-content"][data-entered]')
          .waitFor();
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(await input.inputValue()).toBe("Keep my draft");
      if (compact) {
        await page.locator("[data-chat-tools-trigger]:focus").waitFor();
        await page.setViewportSize({ width: 390, height: 760 });
      }
      await revealChatActions(page);
      await button("Открыть браузер").click();
      const browserPanel = page.locator("[data-right-panel] [data-browser]");
      const entrance = () =>
        browserPanel.evaluate((node) => getComputedStyle(node).animationName);
      expect(await entrance()).toBe(compact ? "none" : "workspace-panel-in");
      if (!compact) {
        const expand = button("Развернуть браузер");
        await expand.focus();
        await page.keyboard.press("Enter");
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await entrance()).toBe("none");
      }
      await main.waitFor({ state: "hidden" });
      for (let i = 0; i < 3; i++) {
        await advance("fragment");
        await page.evaluate(() => new Promise(requestAnimationFrame));
      }
      expect(await main.textContent()).not.toContain("шаг");
      if (compact) await revealChatActions(page);
      await button(
        compact ? "Скрыть браузер" : "Вернуть браузер в панель",
      ).click();
      await main.getByText("шаг шаг шаг", { exact: true }).waitFor();
      await advance("fragment");
      await main.getByText("шаг шаг шаг шаг", { exact: true }).waitFor();
      expect(await input.inputValue()).toBe("Keep my draft");
      if (compact) await page.setViewportSize({ width: 1100, height: 760 });
      else await button("Скрыть браузер").click();
      const first = main.getByRole("button", { name: /pwd/ });
      await first.click();
      await advance();
      await main.getByText("workspace", { exact: true }).waitFor();
      await first.click();
      await ordered(false);
      const panel = main
        .locator("details")
        .filter({ hasText: "Долгие команды" });
      expect(await panel.count()).toBe(0);
      await main
        .locator('[data-state="running"] > button')
        .filter({ hasText: "bun test" })
        .waitFor();
      await page.clock.fastForward(6100);
      if (slow === "messages")
        await page.setViewportSize({ width: 360, height: 844 });
      await panel.locator("summary").click();
      await panel.getByText("Подготовка", { exact: true }).waitFor();
      await advance("output");
      await panel.getByText("Проверено 12 файлов", { exact: true }).waitFor();
      expect(await panel.getByText("Подготовка", { exact: true }).count()).toBe(
        0,
      );
      const box = await panel.boundingBox();
      const composer = await page
        .locator("[data-chat-composer] form")
        .boundingBox();
      expect(box && composer && box.y + box.height <= composer.y).toBe(true);
      const stack = page.locator("[data-chat-widgets]");
      const bounds = await stack.boundingBox();
      expect(
        box &&
          bounds &&
          box.y >= bounds.y &&
          box.y + box.height <= bounds.y + bounds.height,
      ).toBe(true);
      const size = page.viewportSize();
      if (!size) throw Error("Missing viewport");
      await page.setViewportSize({ width: 360, height: 390 });
      await stack.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const disclosure = panel.locator("summary");
      await disclosure.scrollIntoViewIfNeeded();
      expect(
        await disclosure.evaluate((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return node.contains(
            document.elementFromPoint(x + width / 2, y + height / 2),
          );
        }),
      ).toBe(true);
      await disclosure.click();
      expect(await panel.getAttribute("open")).toBeNull();
      await disclosure.press("Enter");
      await panel.getByText("Проверено 12 файлов", { exact: true }).waitFor();
      await page.setViewportSize(size);
      expect(
        await panel.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      if (slow === "messages")
        await page.setViewportSize({ width: 1100, height: 760 });
      await advance();
      await panel.waitFor({ state: "detached" });
      await page.locator('header [data-mascot="done"]').waitFor();
      await page
        .locator("body[data-pending][data-received]")
        .waitFor({ state: "attached" });
      await main.getByRole("button", { name: "Скопировать ответ" }).waitFor();
      await ordered(slow === "details");
      await advance("release");
      await ordered(true);
      const summary = "Вызовы инструментов · 1";
      const tools = main.getByRole("button", { name: summary });
      await tools.press("Enter");
      const trace = main.getByRole("region", { name: summary });
      const done = trace.getByText("Готово", { exact: true });
      await done.waitFor();
      expect(
        await done.evaluate((el) => {
          const row = el.closest('[role="listitem"]');
          return (
            row &&
            el.clientWidth < row.clientWidth / 2 &&
            getComputedStyle(el).fontFamily === getComputedStyle(row).fontFamily
          );
        }),
      ).toBe(true);
      await page.setViewportSize({ width: 320, height: 740 });
      expect(
        await done.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await tools.press("Space");
      expect(await tools.getAttribute("aria-expanded")).toBe("false");
      await page.setViewportSize({ width: 1100, height: 760 });
      await page.reload();
      await open();
      await page.setViewportSize({ width: 360, height: 740 });
      await ordered(true);
      expect(
        await main.getByRole("button", { name: "Скопировать ответ" }).count(),
      ).toBe(1);
      const launches = main.getByRole("button", { name: /Запущен подагент/ });
      expect(await launches.count()).toBe(3);
      expect(await launches.nth(1).innerText()).toContain("Готово");
      await launches.nth(1).click();
      await main.getByText("Проверка Бета", { exact: true }).waitFor();
      expect(
        await main.getByText("Проверка Альфа", { exact: true }).count(),
      ).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  25000,
);

test("chat rows keep the last launched agent and open actions without navigating", async () => {
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "chat-list")
    .replace(localeMarker, "en");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 720 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    await page.route("**/*", (route) =>
      route.request().url() === appOrigin
        ? route.fulfill({ contentType: "text/html", body: html })
        : route.abort(),
    );
    await page.addInitScript(() => {
      const now = Date.now();
      const items = ["Codex", "Claude"].map((name) => ({
        id: name.toLowerCase(),
        kind: name.toLowerCase(),
        name,
        enabled: true,
        available: true,
      }));
      let revision = 0;
      function publish() {
        const node = (title: string, turn: Json, online = true) => ({
          online,
          snapshot: {
            revision,
            plugins: {
              chats: [{ id: "shared", title, updatedAt: now }],
              providers: { items, turns: { shared: turn } },
            },
          },
        });
        window.__infReceive?.({
          type: "view",
          view: {
            local: null,
            nodes: {
              laptop: node(
                "Primary",
                revision === 1
                  ? { id: "a", status: "completed", provider: "codex" }
                  : {
                      id: "b",
                      status: revision === 2 ? "queued" : "running",
                      provider: "claude",
                      lastRunProvider: revision === 2 ? "codex" : "claude",
                    },
              ),
              remote: node("Remote", {
                id: "r",
                status: "completed",
                provider: "claude",
              }),
              server: node("Notes", null, false),
            },
          },
        });
      }
      const update = () => {
        revision++;
        publish();
      };
      window.addEventListener("advance", update);
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage = JSON.parse(raw);
          if (message.type === "ready") return update();
          if (message.type !== "dispatch") return;
          const { id, action, target } = message;
          let Ok: Json = null;
          if (action.action === "models") Ok = [{ id: "demo", name: "Demo" }];
          if (action.action === "messages" || action.action === "details") {
            document.body.dataset.history = target;
            Ok = { messages: [], hasMore: false };
          }
          window.__infReceive?.({ type: "response", id, result: { Ok } });
        },
      };
    });
    await page.goto(appOrigin);
    const list = page.getByRole("region", { name: "Chats", exact: true });
    const primary = list.getByRole("button", { name: /^Primary/ });
    const remote = list.getByRole("button", { name: /^Remote/ });
    const menu = page.getByRole("menu", {
      name: /Actions for "Remote" on remote/,
    });
    const codex = primary.getByRole("img", { name: /Last agent .*Codex/ });
    await codex.waitFor();
    await remote.getByRole("img", { name: /Claude/ }).waitFor();
    expect(await list.getByRole("img").count()).toBe(2);
    expect(await page.locator("body").getAttribute("data-history")).toBeNull();
    await primary.tap();
    const picker = page.getByRole("button", { name: /^Choose model/ });
    await picker.click();
    await page.getByRole("button", { name: "Show models for Claude" }).click();
    await page.getByRole("button", { name: "Demo", exact: true }).click();
    await page.locator("[data-chat-composer] textarea").fill("Unsent draft");
    expect(await codex.isVisible()).toBe(true);

    async function dismiss(fromActions = false) {
      await menu.getByText("Last agent — Claude", { exact: true }).waitFor();
      await menu.getByRole("menuitem", { name: "Rename" }).waitFor();
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      if (fromActions) {
        await list
          .getByRole("button", { name: /^Actions for "Remote"/ })
          .and(page.locator(":focus"))
          .waitFor();
      } else {
        await remote.and(page.locator(":focus")).waitFor();
      }
      expect(await primary.getAttribute("aria-current")).toBe("true");
      expect(await page.locator("body").getAttribute("data-history")).toBe(
        "laptop",
      );
    }
    for (const key of ["Shift+F10", "ContextMenu"]) {
      await remote.press(key);
      await menu.waitFor();
      await page.keyboard.press("ArrowDown");
      await dismiss();
    }
    await remote.click({ button: "right" });
    await dismiss();
    await list.getByRole("button", { name: /^Actions for "Remote"/ }).tap();
    await dismiss(true);
    await page.evaluate(() => window.dispatchEvent(new Event("advance")));
    await primary.getByText("Queued").waitFor();
    expect(await codex.isVisible()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("advance")));
    await primary.getByRole("img", { name: /Claude/ }).waitFor();
    await primary.getByRole("img", { name: "Working…" }).waitFor();

    await page.setViewportSize({ width: 390, height: 680 });
    await page.getByRole("button", { name: "Chats", exact: true }).tap();
    await remote.tap({ trial: true });
    const box = await remote.boundingBox();
    if (!box) throw Error("Missing remote chat");
    const touch = await page.context().newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: box.x + 20, y: box.y + 16 }],
    });
    await menu.waitFor();
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await dismiss();
    await remote.tap();
    await list.waitFor({ state: "hidden" });
    await page.waitForSelector('body[data-history="remote"]');
  } finally {
    await browser.close();
  }
}, 20000);

test("manual disclosures survive the live window, history insertion and chat switches without crossing owners or forks", async () => {
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "disclosures")
    .replace(localeMarker, "en");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 900 },
      reducedMotion: "reduce",
      hasTouch: true,
    });
    page.setDefaultTimeout(4000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) =>
      route.request().url() === appOrigin
        ? route.fulfill({ contentType: "text/html", body: html })
        : route.abort(),
    );
    await page.addInitScript(() => {
      const now = Date.now();
      let phase = 0;
      let group = "a";
      let delayJournal = false;
      let clipped = false;
      let revision = 0;
      const position = (order: number) => ({ offset: 0, order });
      const command = (order: number) => ({
        kind: "command",
        id: String(order),
        text: "bun test",
        position: position(order),
        status: "completed",
      });
      const diff = (order: number) => ({
        kind: "diff",
        path: "same.ts",
        position: position(order),
        text: "@@ -1 +1 @@\n-a\n+b",
      });
      function turn(full = false): Record<string, Json> {
        const status = full ? "completed" : "running";
        if (clipped)
          return {
            id: "turn",
            provider: "codex",
            status,
            tools: [],
            activities: [
              {
                kind: "result",
                id: "later",
                title: "Later call",
                text: "Visible",
              },
            ],
          };
        return {
          id: "turn",
          provider: "codex",
          status,
          thinking: "Reviewing",
          subagents: full
            ? [{ id: "agent-1", name: `Inspector ${group}`, status }]
            : [],
          tools: (phase ? [10, 11, 14] : [10, 14]).map((order) => ({
            id: String(order),
            name: "Read",
            status,
            position: position(order),
          })),
          runningCommands: full
            ? []
            : [
                {
                  ...command(12),
                  text: "bun run build",
                  startedAt: now - 9000,
                },
              ],
          activities: [
            ...(full ? [command(1)] : []),
            command(2),
            command(3),
            ...(phase ? [command(4)] : []),
            {
              kind: "output",
              id: "3",
              text: phase ? "New output" : "Initial output",
            },
            ...(full ? [diff(5)] : []),
            diff(6),
            {
              kind: "result",
              id: "read",
              title: group === "a" ? "Result" : "Separate group result",
              text: "Contents",
              position: position(7),
            },
            {
              kind: "plan",
              steps: [{ text: "Review", status }],
              position: position(8),
            },
            { ...command(12), text: "bun run build", status },
            ...(phase ? [{ ...command(13), text: "bun run lint" }] : []),
            ...(full
              ? [
                  {
                    kind: "result",
                    id: "14",
                    title: "Read details",
                    text: "Done",
                    position: position(14),
                  },
                ]
              : []),
            {
              kind: "citation",
              url: "https://example.test/guide",
              title: "Guide",
            },
            {
              kind: "subagent",
              id: "agent-1",
              status,
              step: { id: 1, kind: "read", label: `log-${group}.ts`, status },
            },
          ],
        };
      }
      function publish() {
        const node = (title: string, primary: boolean) => {
          const chat = {
            id: "same",
            title,
            updatedAt: now,
            messageCount: phase < 2 ? 3 : 4,
          };
          const current =
            phase < 2
              ? turn()
              : { id: "turn", provider: "codex", status: "completed" };
          const chats = primary
            ? [chat, { ...chat, id: "fork", title: "Fork" }]
            : [chat];
          const turns = { same: current, fork: { ...current, forkOf: "turn" } };
          return {
            online: true,
            snapshot: {
              revision: ++revision,
              plugins: {
                chats,
                providers: { items: [], turns },
                // Older owners do not publish their own device-group scope.
                settings: primary
                  ? { scope: group.repeat(64), themes: {} }
                  : null,
              },
            },
          };
        };
        window.__infReceive?.({
          type: "view",
          view: {
            local: null,
            nodes: {
              desk: node("Original", true),
              laptop: node("Other", false),
            },
          },
        });
      }
      window.addEventListener("advance", () => {
        phase++;
        publish();
      });
      window.addEventListener("switch-group", () => {
        group = group === "a" ? "b" : "a";
        publish();
      });
      window.addEventListener("delay-journal", () => {
        delayJournal = true;
      });
      window.addEventListener("clip", () => {
        clipped = !clipped;
        publish();
      });
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage = JSON.parse(raw);
          if (message.type === "ready") return publish();
          if (message.type !== "dispatch") return;
          const { id, action, target } = message;
          const payload = action.payload as {
            before?: number;
            turnId?: string;
          };
          let Ok: Json = null;
          if (action.action === "messages") {
            const earlier = !!payload.before;
            const start = earlier ? 1 : 3;
            const turnId = earlier ? "older" : "turn";
            const messages = [
              {
                id: start,
                turnId,
                role: "user",
                createdAt: now,
                text: "Prompt",
              },
            ];
            if (earlier || phase >= 2)
              messages.push({
                id: start + 1,
                turnId,
                role: "assistant",
                createdAt: now,
                text: earlier ? "Earlier" : "Saved",
              });
            Ok = { messages, hasMore: !earlier };
          } else if (action.action === "details") {
            Ok = { ...turn(true), id: payload.turnId ?? "" };
          }
          const reply = () =>
            window.__infReceive?.({ type: "response", id, result: { Ok } });
          if (action.action === "details" && delayJournal) {
            delayJournal = false;
            document.body.dataset.pending = group;
            window.addEventListener("release-journal", reply, { once: true });
            return;
          }
          if (target === "laptop" && action.action === "messages" && !phase)
            window.addEventListener("release", reply, { once: true });
          else reply();
        },
      };
    });
    await page.goto(appOrigin);
    const select = (name: string) =>
      page
        .locator(".workspace-sidebar")
        .getByText(name, { exact: true })
        .click();
    const signal = (name: string) =>
      page.evaluate((event) => window.dispatchEvent(new Event(event)), name);
    const history = page.locator(".chat-history");
    const replies = history.locator(
      '[data-slot="message"][data-from="assistant"]',
    );
    const last = replies.last();
    const button = (name: RegExp) => last.getByRole("button", { name });
    const expanded = (row: Locator) => row.getAttribute("aria-expanded");
    const reasoning = button(/Reasoning/);
    const traces = button(/Tool calls/).first();
    const singleTrace = button(/Tool calls/).nth(1);
    const group = button(/Ran \d+ commands/).first();
    const running = page
      .locator("details")
      .filter({ hasText: "Long-running commands" });
    const build = button(/bun run build/);
    const commands = button(/bun test/);
    const files = button(/same\.ts/);
    const plan = button(/Plan/);
    const result = button(/Result/);
    const sources = button(/source/i);
    const storage = () =>
      page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
    await select("Original");
    expect(await expanded(reasoning)).toBe("true");
    const initialStorage = await storage();
    await reasoning.press("Enter");
    await traces.press("Space");
    await singleTrace.press("Space");
    await singleTrace.press("Space");
    await build.tap();
    await running.locator("summary").press("Enter");
    expect(await running.getAttribute("open")).not.toBeNull();
    await group.tap();
    await commands.nth(1).tap();
    const originalDiff = await expanded(files);
    await files.tap();
    await result.press("Space");
    await plan.press("Enter");
    await plan.press("Enter");
    await sources.tap();
    await last.getByText("Initial output").waitFor();
    expect(await storage()).toBe(initialStorage);
    await signal("clip");
    await button(/Later call/).waitFor();
    await group.waitFor({ state: "detached" });
    await signal("clip");
    await last.getByText("Initial output").waitFor();
    expect(await expanded(reasoning)).toBe("false");
    await select("Other");
    expect(await running.getAttribute("open")).toBeNull();
    expect(await expanded(group)).toBe("false");
    expect(await expanded(reasoning)).toBe("true");
    await select("Original");
    await signal("release");
    expect(await running.getAttribute("open")).not.toBeNull();
    expect(await expanded(reasoning)).toBe("false");
    expect(await expanded(traces)).toBe("false");
    await page.setViewportSize({ width: 390, height: 625 });
    await signal("advance");
    await last.getByText("New output").waitFor();
    expect(await expanded(reasoning)).toBe("false");
    await page.setViewportSize({ width: 1100, height: 900 });
    expect(await expanded(reasoning)).toBe("false");
    await reasoning.press("Space");
    expect(await expanded(traces)).toBe("false");
    expect(await expanded(button(/Running 2 commands/))).toBe("true");
    expect(await expanded(build)).toBe("true");
    expect(await expanded(commands.nth(2))).toBe("false");
    await signal("advance");
    await last.getByText("Saved", { exact: true }).waitFor();
    await button(/Ran 4 commands/).waitFor();
    const verify = async () => {
      expect(await expanded(button(/Read details/))).toBe("true");
      expect(await expanded(button(/Ran 2 commands/))).toBe("true");
      expect(await expanded(build)).toBe("true");
      expect(await expanded(group)).toBe("true");
      expect(
        await commands.evaluateAll((rows) =>
          rows.map((row) => row.getAttribute("aria-expanded")),
        ),
      ).toEqual(["false", "false", "true", "false"]);
      expect(await expanded(files.first())).toBe(originalDiff);
      expect(await expanded(files.nth(1))).not.toBe(originalDiff);
      expect(await expanded(result)).toBe("true");
      expect(await expanded(reasoning)).toBe("true");
      expect(await expanded(plan)).toBe("true");
      expect(await expanded(sources)).toBe("true");
    };
    await verify();
    await history
      .getByRole("button", { name: "Show earlier messages" })
      .click();
    await history
      .getByText("Earlier", { exact: true })
      .scrollIntoViewIfNeeded();
    expect(
      await expanded(
        replies.first().getByRole("button", { name: /Ran 4 commands/ }),
      ),
    ).toBe("false");
    await last.scrollIntoViewIfNeeded();
    await verify();
    await select("Fork");
    expect(await expanded(group)).toBe("false");
    expect(await expanded(reasoning)).toBe("false");
    expect(await expanded(plan)).toBe("false");
    await select("Original");
    await verify();
    const strip = page.locator("[data-chat-composer] [data-agent-panel]");
    const agents = strip.getByRole("button", { name: /Subagents/ });
    await agents.press("Enter");
    await strip.getByText("Inspector a").waitFor();
    await signal("switch-group");
    expect(await expanded(button(/Separate group result/))).toBe("false");
    expect(await result.count()).toBe(0);
    expect(await expanded(group)).toBe("false");
    expect(await expanded(agents)).toBe("false");
    await agents.press("Enter");
    await strip.getByText("Inspector b").click();
    const main = page.locator("main");
    await main.getByText(/log-b\.ts/).waitFor();
    await signal("switch-group");
    await main.getByText(/log-a\.ts/).waitFor();
    expect(await main.getByText(/log-b\.ts/).count()).toBe(0);
    await page.getByRole("button", { name: /Back to chat/ }).click();
    await verify();

    // Both the composer and timeline must ignore a late archive even if the
    // bridge, node, chat, turn, agent and step IDs have all stayed the same.
    await signal("delay-journal");
    await signal("switch-group");
    await page.locator('body[data-pending="b"]').waitFor();
    expect(await strip.count()).toBe(0);
    await signal("switch-group");
    await strip.getByText("Inspector a").waitFor();
    await signal("release-journal");
    await verify();
    expect(await strip.getByText("Inspector b").count()).toBe(0);
    await strip.getByText("Inspector a").click();
    await main.getByText(/log-a\.ts/).waitFor();
    expect(await main.getByText(/log-b\.ts/).count()).toBe(0);
    await page.getByRole("button", { name: /Back to chat/ }).click();
    await agents.press("Enter");
    await group.press("Space");
    await select("Other");
    await result.press("Space");
    await page.evaluate(() => {
      location.hash = "/plugins";
    });
    await history.waitFor({ state: "hidden" });
    await signal("switch-group");
    await page.evaluate(() => {
      location.hash = "/";
    });
    await history.waitFor();
    expect(await expanded(button(/Separate group result/))).toBe("false");
    expect(await result.count()).toBe(0);
    await signal("switch-group");
    expect(await expanded(result)).toBe("true");
    await select("Original");
    expect(await expanded(group)).toBe("false");
    await page.setViewportSize({ width: 320, height: 680 });
    await group.tap();
    await verify();
    await commands.nth(2).tap();
    await group.tap();
    await group.tap();
    expect(await expanded(commands.nth(2))).toBe("false");
    expect(
      await history.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);

test("nested subagents fold in place and show only the selected journal without losing a draft", async () => {
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "agents")
    .replace(localeMarker, "en");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 720 },
    });
    page.setDefaultTimeout(4000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) =>
      route.request().url() === appOrigin
        ? route.fulfill({ contentType: "text/html", body: html })
        : route.abort(),
    );
    await page.addInitScript(() => {
      const now = Date.now();
      let revision = 0;
      const read = { id: 1, kind: "read", label: "view.ts", status: "running" };
      const command = {
        id: 2,
        kind: "command",
        label: "bun test",
        status: "completed",
      };
      const child = {
        id: "agent-1",
        name: "Inspector",
        status: "running",
        task: "Check layout",
      };
      function turn(): Record<string, Json> {
        return {
          id: "turn",
          status: revision > 2 ? "waiting" : "running",
          provider: "codex",
          context: { used: 9000, limit: 100000 },
          activityRevision: revision,
          subagents: [
            { ...child, step: revision > 2 ? command : read },
            {
              id: "agent-2",
              name: "Reviewer",
              status: "completed",
              result: "Looks good",
            },
            ...[3, 4, 5].map((id) => ({
              id: `agent-${id}`,
              name: `Worker ${id}`,
              status: "running",
            })),
          ],
        };
      }
      function publish() {
        const chats = [
          { id: "1", title: "Sidebar", updatedAt: now, messageCount: 0 },
        ];
        const turns: Json = revision ? { "1": turn() } : {};
        window.__infReceive?.({
          type: "view",
          view: {
            local: null,
            nodes: {
              mac: {
                online: true,
                snapshot: {
                  revision: revision + 1,
                  plugins: { chats, providers: { items: [], turns } },
                },
              },
            },
          },
        });
      }
      window.addEventListener("advance", () => {
        revision++;
        publish();
      });
      window.ReactNativeWebView = {
        postMessage(raw) {
          const request: PageMessage = JSON.parse(raw);
          if (request.type === "ready") return publish();
          if (request.type !== "dispatch") return;
          const { id, action } = request;
          if (action.action === "details") {
            document.body.dataset.requested = "true";
            const agent = {
              kind: "subagent",
              id: child.id,
              status: "running",
              at: now,
            };
            const activities: Json[] = [
              agent,
              { ...agent, step: read },
              {
                ...agent,
                id: "agent-2",
                step: { ...read, label: "sibling-file.ts" },
              },
            ];
            if (revision > 2)
              activities.push(
                { ...agent, step: { ...read, status: "completed" } },
                { ...agent, step: command },
              );
            window.__infReceive?.({
              type: "response",
              id,
              result: { Ok: { ...turn(), activities } },
            });
          } else {
            const Ok =
              action.action === "messages"
                ? { messages: [], hasMore: false }
                : null;
            window.__infReceive?.({ type: "response", id, result: { Ok } });
          }
        },
      };
    });
    await page.goto(appOrigin);
    const advance = () =>
      page.evaluate(() => window.dispatchEvent(new Event("advance")));
    const side = page.locator(".workspace-sidebar");
    const input = page.locator("[data-chat-composer] textarea");
    await side.getByText("Sidebar", { exact: true }).click();
    await input.fill("Keep me");
    await advance();
    const toggle = side.locator("button[aria-label*=subagents]");
    await toggle.waitFor();
    const bounds = await toggle.boundingBox();
    await toggle.hover();
    await page.mouse.down();
    expect(await toggle.boundingBox()).toEqual(bounds);
    await page.mouse.up();
    await advance();
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    expect(await toggle.boundingBox()).toEqual(bounds);
    expect(await side.getByText("Inspector").isVisible()).toBe(false);
    expect(await page.locator("body[data-requested]").count()).toBe(0);
    await toggle.press("Enter");
    await side.getByText(/view\.ts/).waitFor();
    await side.getByText("Inspector").click();
    const main = page.locator("main");
    await main.getByText("Started", { exact: true }).waitFor();
    expect(await input.count()).toBe(0);
    await advance();
    await side.getByText(/bun test/).waitFor();
    expect(await side.getByText(/view\.ts/).count()).toBe(0);
    await main.getByText(/bun test/).waitFor();
    await main.locator("ol time").nth(2).waitFor();
    expect(await main.getByText(/view\.ts/).count()).toBe(1);
    expect(await main.getByText(/sibling-file/).count()).toBe(0);
    const journal = main.locator("details").filter({ hasText: "Activity" });
    await journal.locator("summary").press("Space");
    expect(await journal.getAttribute("open")).toBeNull();
    await main.getByText("Respond in the main chat").click();
    expect(await input.inputValue()).toBe("Keep me");

    await toggle.click();
    const strip = page.locator("[data-chat-composer] [data-agent-panel]");
    const agents = strip.getByRole("button", { name: /Subagents/ });
    const controls = main.locator("[data-prompt-controls]");
    const meter = controls.getByRole("button", { name: /Context window: 9%/ });
    await meter.waitFor();
    for (const width of [1100, 669, 320]) {
      await page.setViewportSize({ width, height: 660 });
      if (width < 768) {
        const gutter = width === 669 ? "40px" : "12px";
        const trailing = width === 669 ? gutter : "24px";
        const padding = await main
          .locator(".chat-viewport, [data-chat-composer]")
          .evaluateAll((els) =>
            els.map((el) => {
              const { paddingLeft, paddingRight } = getComputedStyle(el);
              return [paddingLeft, paddingRight];
            }),
          );
        expect(padding).toEqual([
          [gutter, trailing],
          [gutter, trailing],
        ]);
      }
      const edges = await main
        .locator(
          ".chat-viewport [role=log], [data-chat-composer] [data-agent-panel], [data-chat-composer] form",
        )
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const { left, right } = node.getBoundingClientRect();
            return [left, right];
          }),
        );
      expect(edges).toEqual([edges[0], edges[0], edges[0]]);
      // Read both boxes in the same frame during the composer's entrance.
      const { left, ring, right, hit } = await meter.evaluate((el) => {
        const group = el.closest("[data-prompt-controls]");
        const buttons = Array.from(
          group?.querySelectorAll<Element>("button") ?? [],
        );
        const index = buttons.indexOf(el);
        const ring = el.getBoundingClientRect();
        return {
          left: buttons[index - 1].getBoundingClientRect().toJSON(),
          ring: ring.toJSON(),
          right: buttons[index + 1].getBoundingClientRect().toJSON(),
          hit: el.contains(
            document.elementFromPoint(
              ring.x + ring.width / 2,
              ring.y + ring.height / 2,
            ),
          ),
        };
      });
      expect(left.right).toBeLessThanOrEqual(ring.left);
      expect(ring.right).toBeLessThanOrEqual(right.left);
      expect(left.top + left.bottom).toBe(ring.top + ring.bottom);
      expect(ring.top + ring.bottom).toBe(right.top + right.bottom);
      expect(right.right).toBeLessThanOrEqual(width);
      expect(hit).toBe(true);
      expect(await meter.innerText()).toBe("");
    }
    await meter.press("Enter");
    await controls.getByText("Free", { exact: true }).waitFor();
    expect(await agents.getAttribute("aria-expanded")).toBe("false");
    await page.keyboard.press("Escape");
    await agents.press("Enter");
    await strip.getByText("Inspector", { exact: true }).waitFor();
    expect(await meter.getAttribute("aria-expanded")).toBe("false");
    await strip.getByText("Inspector", { exact: true }).click();
    await journal.waitFor();
    expect(await journal.getAttribute("open")).toBeNull();
    await page.getByRole("button", { name: /Back to chat/ }).click();
    expect(await agents.getAttribute("aria-expanded")).toBe("true");
    // The soft keyboard leaves room for only part of each scrollable region.
    await page.setViewportSize({ width: 320, height: 470 });
    const text = "One\nTwo\nThree\nFour\nFive";
    await input.fill(text);
    const visibleHistory = await main.evaluate((element) => {
      const top = element
        .querySelector(".chat-history")
        ?.getBoundingClientRect().top;
      const composer = element
        .querySelector("[data-chat-composer]")
        ?.getBoundingClientRect();
      if (
        top === undefined ||
        !composer ||
        composer.bottom > element.getBoundingClientRect().bottom + 1
      )
        return 0;
      return composer.top - top;
    });
    expect(visibleHistory).toBeGreaterThan(64);
    expect(
      await strip
        .locator(":scope > ul")
        .evaluate((el) => el.scrollHeight > el.clientHeight),
    ).toBe(true);
    for (let i = 0; i < 5; i++) await input.press("ArrowUp");
    expect(await input.evaluate((el) => el.scrollTop)).toBe(0);
    for (let i = 0; i < 5; i++) await input.press("ArrowDown");
    expect(await input.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await agents.press("Enter");
    expect(await agents.getAttribute("aria-expanded")).toBe("false");
    expect(await input.inputValue()).toBe(text);
    await input.fill("Keep me");
    await page.setViewportSize({ width: 320, height: 660 });

    await page.getByRole("button", { name: "Show sidebar" }).click();
    const drawer = page.getByRole("dialog");
    await drawer.getByRole("button", { name: /Show subagents/ }).click();
    await drawer.getByText("Reviewer").click();
    await main.getByText("Looks good").waitFor();
    await drawer.waitFor({ state: "hidden" });
    await journal.locator("summary").waitFor();
    expect(await journal.getAttribute("open")).not.toBeNull();
    expect(await main.getByText(/view\.ts/).count()).toBe(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(320);
    await page.getByRole("button", { name: /Back to chat/ }).click();
    expect(await input.inputValue()).toBe("Keep me");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20000);

test.each([390, 1180])(
  "windowed history and chat list keep independent reading positions at %i px",
  async (width) => {
    const html = (require("../dist-mobile/page.js") as string)
      .replace(channelMarker, "history")
      .replace(localeMarker, "en");
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const compact = width < 600;
      const page = await browser.newPage({
        viewport: { width, height: 760 },
        hasTouch: compact,
        isMobile: compact,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(5000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/*", (route) =>
        route.request().url() === appOrigin
          ? route.fulfill({ contentType: "text/html", body: html })
          : route.abort(),
      );
      await page.addInitScript(() => {
        const now = Date.now();
        let revision = 0;
        let saved = false;
        let offline = false;
        let peerOffline = false;
        let holdOwner = false;
        let replaced = false;
        let fail = false;
        let hold = false;
        let release: (() => void) | undefined;
        let text = "Streaming";
        let group = "a";
        const length = (node: string) =>
          119 + Number(saved && node === "atlas");
        function publish() {
          revision++;
          const node = (owner: string) => ({
            online: owner === "atlas" ? !offline : !peerOffline,
            snapshot: {
              revision,
              plugins: {
                settings: owner === "luna" ? { scope: group.repeat(64) } : null,
                chats: Array.from({ length: 360 }, (_, i) => ({
                  id: String(i),
                  archived: i >= 300,
                  title: i ? `Chat ${i}` : "Shared title",
                  updatedAt: now - i * 3600000,
                  messageCount: length(owner),
                })),
                providers: {
                  items: [
                    {
                      id: "codex",
                      name: "Codex",
                      kind: "codex",
                      available: true,
                      enabled: true,
                    },
                  ],
                  turns:
                    owner === "atlas"
                      ? {
                          "0": {
                            id: "reply",
                            provider: "codex",
                            status: saved ? "completed" : "running",
                            text: saved ? "" : text,
                            tools: [],
                            subagents: [
                              {
                                id: "worker",
                                name: "Reviewer",
                                status: "completed",
                              },
                            ],
                          },
                        }
                      : ({} as Json),
                },
              },
            },
          });
          window.__infReceive?.({
            type: "view",
            view: {
              local: null,
              nodes: { atlas: node("atlas"), luna: node("luna") },
            },
          });
        }
        window.addEventListener("token", () => {
          text += " more";
          publish();
        });
        window.addEventListener("stream", () => {
          text += " more words".repeat(80);
          text += "\n\n\\[x_i=\\frac{1}{i}\\]";
          publish();
        });
        window.addEventListener("hold", () => {
          hold = true;
        });
        window.addEventListener("hold-owner", () => {
          holdOwner = true;
          document.body.dataset.ownerReads = "0";
        });
        window.addEventListener("toggle-peer", () => {
          peerOffline = !peerOffline;
          publish();
        });
        window.addEventListener("switch-group", () => {
          group = group === "a" ? "b" : "a";
          publish();
        });
        window.addEventListener("save", () => {
          saved = true;
          publish();
        });
        window.addEventListener("release", () => {
          hold = false;
          holdOwner = false;
          release?.();
          release = undefined;
        });
        window.addEventListener("offline", () => {
          offline = true;
          publish();
        });
        window.addEventListener("replace", () => {
          offline = false;
          if (replaced) text = "Fresh owner response";
          replaced = true;
          publish();
        });
        window.addEventListener("fail", () => {
          fail = true;
        });
        window.ReactNativeWebView = {
          postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") return publish();
            if (message.type !== "dispatch") return;
            const { id, target, action } = message;
            if (
              action.plugin === "chats" &&
              ["rename", "archive", "delete"].includes(action.action)
            )
              document.body.dataset.mutation = `${group}:${action.action}`;
            const send = (Ok: Json) =>
              window.__infReceive?.({ type: "response", id, result: { Ok } });
            if (
              action.action === "details" &&
              (action.payload as { turnId?: string }).turnId === "59"
            )
              return send({
                id: "59",
                provider: "codex",
                status: "completed",
                tools: [],
                activities: [
                  {
                    kind: "result",
                    id: "read",
                    title: "Archived result",
                    text: "Archived output",
                  },
                ],
              });
            if (action.action !== "messages") return send(null);
            const { before } = action.payload as { before?: number };
            if (replaced && target === "atlas") {
              const { dataset } = document.body;
              dataset.reads = [dataset.reads, before ?? "tail"]
                .filter(Boolean)
                .join(",");
              if (fail) {
                fail = false;
                return send(null);
              }
            }
            const last = before ? before - 1 : length(target);
            const first = Math.max(1, last - 19);
            const messages = Array.from(
              { length: last - first + 1 },
              (_, index) => {
                const id = first + index;
                return {
                  id,
                  createdAt: now + id,
                  role: id % 2 ? "user" : "assistant",
                  turnId: id >= 119 ? "reply" : String(Math.ceil(id / 2)),
                  text:
                    id === 120
                      ? text
                      : `${target}-${id}${replaced ? " new" : ""}${" line".repeat(id % 9)}${id === 1 ? " $x_i$" : ""}`,
                };
              },
            );
            const respond = () => send({ messages, hasMore: first > 1 });
            if (holdOwner && target === "atlas") {
              const { dataset } = document.body;
              dataset.ownerReads = String(Number(dataset.ownerReads) + 1);
              release = respond;
              return;
            }
            if ((before && hold) || (group === "b" && target === "atlas"))
              release = respond;
            else respond();
          },
        };
      });
      await page.goto(appOrigin);
      const sidebar = page.getByRole("region", { name: "Chats", exact: true });
      const chats = sidebar.locator("button[aria-keyshortcuts]");
      async function open() {
        if (compact)
          await page.getByRole("button", { name: "Show sidebar" }).tap();
        await chats.first().waitFor();
      }
      async function choose(index: number) {
        if (compact) await chats.nth(index).tap();
        else await chats.nth(index).click();
      }
      await open();
      expect(await chats.count()).toBeLessThan(40);
      // A menu can be scaled during its opening transition. Scroll offsets
      // and the final rows still belong to unscaled layout coordinates.
      const list = sidebar.locator(
        ".overflow-y-auto:has(button[aria-keyshortcuts])",
      );
      await sidebar.evaluate((node) => {
        node.style.transform = "scale(.94)";
      });
      await list.evaluate((box) => {
        box.scrollTop = box.scrollHeight;
      });
      await settle();
      const last = chats.last();
      expect(await last.innerText()).toContain("Chat 299");
      const lastBox = await last.boundingBox();
      const listBox = await list.boundingBox();
      if (!lastBox || !listBox) throw Error("Missing scaled list");
      expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(
        listBox.y + listBox.height + 1,
      );
      expect(lastBox.y + lastBox.height).toBeGreaterThan(
        listBox.y + listBox.height - 30,
      );
      await list.evaluate((box) => {
        box.scrollTop = 0;
      });
      await sidebar.evaluate((node) => {
        node.style.removeProperty("transform");
      });
      await settle();
      const search = sidebar.getByRole("searchbox");
      await sidebar.getByRole("button", { name: "Search chats" }).click();
      await search.fill("Chat 299");
      await sidebar.getByText("Chat 299", { exact: true }).first().waitFor();
      expect(await chats.count()).toBe(2);
      await search.press("Escape");
      const view = page.getByRole("region", { name: "Messages" });
      const archive = sidebar.getByRole("button", {
        name: "Archive",
        exact: true,
      });
      const rename = page.getByRole("menuitem", { name: "Rename" });
      const renameInput = page
        .getByRole("dialog", { name: "Rename chat" })
        .getByRole("textbox");
      const legacyRow = list
        .locator("li[data-virtual-row]")
        .filter({ has: page.getByRole("button", { name: / on atlas$/ }) })
        .nth(5)
        .locator("button[aria-keyshortcuts]");
      async function scrollList(fraction: number) {
        await list.evaluate((box, fraction) => {
          box.scrollTop = box.scrollHeight * fraction;
        }, fraction);
        await settle();
      }
      async function switchGroup(archived: boolean, submit = false) {
        await signal("switch-group");
        await settle();
        if (submit) await page.keyboard.press("Enter");
        expect(await rename.count()).toBe(0);
        expect(await renameInput.count()).toBe(0);
        if (archived) await archive.click();
        await settle();
      }
      // Both groups share the bridge and all chat IDs. Atlas has no scope
      // of its own. Switching groups must dispose of open row actions.
      const branches = sidebar.getByRole("button", { name: /subagents for/ });
      await branches.click();
      for (const archived of [false, true]) {
        if (archived) await archive.click();
        await scrollList(1 / 3);
        await legacyRow.focus();
        const first = await anchor(list);
        await legacyRow.press("Shift+F10");
        await rename.waitFor();
        await switchGroup(archived);
        expect(await list.evaluate((box) => box.scrollTop)).toBe(0);
        if (!archived)
          expect(await branches.getAttribute("aria-expanded")).toBe("true");
        await scrollList(0.6);
        const second = await anchor(list);
        await switchGroup(archived);
        expect(await anchor(list)).toEqual(first);
        await legacyRow.press("Shift+F10");
        await rename.click();
        await renameInput.fill("Private draft");
        await signal("token");
        await settle();
        expect(await renameInput.inputValue()).toBe("Private draft");
        await switchGroup(archived, true);
        expect(await anchor(list)).toEqual(second);
        expect(
          await page.evaluate(() => document.body.dataset.mutation),
        ).toBeUndefined();
        if (!archived) await scrollList(0);
        await switchGroup(archived);
        expect(await anchor(list)).toEqual(first);
      }
      await archive.click();
      await scrollList(0);
      expect(await branches.getAttribute("aria-expanded")).toBe("false");
      await branches.click();
      await choose(0);
      const previous = view.getByRole("button", {
        name: "Show earlier messages",
      });
      async function signal(name: string) {
        await page.evaluate(
          (name) => window.dispatchEvent(new Event(name)),
          name,
        );
      }
      async function settle() {
        await page.evaluate(
          () =>
            new Promise<void>((done) => {
              requestAnimationFrame(() =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => done()),
                ),
              );
            }),
        );
      }
      async function anchor(container = view) {
        await settle();
        return container.evaluate((box) => {
          const y = box.getBoundingClientRect().top;
          const row = Array.from(
            box.querySelectorAll("li[aria-posinset]"),
          ).find((row) => row.getBoundingClientRect().bottom > y);
          if (!row) throw Error("No visible row");
          return {
            text: row.textContent,
            offset: Math.round(row.getBoundingClientRect().top - y),
          };
        });
      }
      const atEnd = () =>
        view.evaluate(
          (box) => box.scrollHeight - box.clientHeight - box.scrollTop,
        );
      // A keyboard or panel transition can temporarily cover the entire
      // viewport. Keep this independent of the composer's minimum height.
      async function streamWhileCovered() {
        const height = await view.evaluate((box) => {
          box.style.height = "0px";
          box.style.paddingBlock = "0px";
          return box.clientHeight;
        });
        expect(height).toBe(0);
        await settle();
        await signal("token");
        await settle();
        await view.evaluate((box) => {
          box.style.removeProperty("height");
          box.style.removeProperty("padding-block");
        });
        await settle();
      }
      await previous.waitFor();
      await settle();
      expect(await atEnd()).toBeLessThanOrEqual(1);
      // An open preview follows text mutations without waiting for a resize.
      const liveTick = page.locator("[data-slot=preview-rail-item]").last();
      if (compact) await liveTick.tap();
      else await liveTick.hover();
      const preview = page.locator("[data-slot=preview-rail-title]");
      await preview.waitFor();
      const initialPreview = await preview.textContent();
      expect(initialPreview).toContain("Streaming");
      await signal("token");
      await preview.filter({ hasText: `${initialPreview} more` }).waitFor();
      if (compact) {
        await view.tap();
        await preview.waitFor({ state: "hidden" });
      } else await page.mouse.move(0, 0);
      await streamWhileCovered();
      expect(await atEnd()).toBeLessThanOrEqual(1);
      const archived = view.getByRole("button", { name: /Archived result/ });
      await archived.press("Enter");
      await view.getByText("Archived output").waitFor();
      await view.focus();
      const first = view.getByText(/^atlas-100\b/);
      await view.evaluate((box) => {
        box.scrollTop = 0;
      });
      await settle();
      await archived.waitFor({ state: "detached" });
      await view.press("End");
      await view.getByText("Archived output").waitFor();
      await view.press("Home");
      await settle();
      const y = (await first.boundingBox())?.y;
      expect(y).toBeGreaterThan(0);
      await previous.click();
      await view.locator("li[aria-setsize='41']").first().waitFor();
      await settle();
      expect((await first.boundingBox())?.y).toBe(y);
      for (let i = 0; i < 3; i++) {
        await previous.click();
        await view
          .locator(`li[aria-setsize='${61 + 20 * i}']`)
          .first()
          .waitFor();
      }
      await view.evaluate((box) => {
        box.scrollTop = box.scrollHeight / 3;
      });
      const atlas = await anchor();
      expect(atlas.text).toContain("atlas-");
      expect(await view.locator("li[aria-posinset]").count()).toBeLessThan(40);
      // The rail fits in the gutter, even with text scrolled behind a pinned panel.
      const bounds = await view.evaluate((box) => {
        function rect(selector: string) {
          const element = document.querySelector(selector);
          if (!element) throw Error(`Missing ${selector}`);
          return element.getBoundingClientRect();
        }
        const log = rect(".chat-viewport [role=log]");
        const panel = rect("[data-chat-composer] [data-agent-panel]");
        const composer = rect("[data-chat-composer] form");
        const rail = rect("nav:has([data-slot=preview-rail-item])");
        const marked = document.elementFromPoint(
          rail.left + rail.width / 2,
          rail.top + rail.height / 2,
        );
        return {
          edges: [log, panel, composer].map(({ left, right }) => [left, right]),
          overlap: rail.left < log.right,
          clickable: !!marked?.closest("[data-slot=preview-rail-item]"),
          exposed: document
            .elementsFromPoint(panel.left + 5, panel.top + 10)
            .some((node) => box.contains(node)),
        };
      });
      const [log, panel, composer] = bounds.edges;
      expect(log).toEqual(panel);
      expect(log).toEqual(composer);
      expect(bounds.overlap).toBe(false);
      expect(bounds.clickable).toBe(true);
      expect(bounds.exposed).toBe(false);
      await signal("stream");
      await view.getByText(/^Streaming more/).waitFor();
      const equation = await view
        .locator("[data-live-reply] .katex")
        .elementHandle();
      expect(await anchor()).toEqual(atlas);
      await streamWhileCovered();
      expect(await equation.evaluate((node) => node.isConnected)).toBe(true);
      expect(await anchor()).toEqual(atlas);
      // A late image or diff changes a measured row above the viewport.
      await view
        .locator("li[aria-posinset]")
        .first()
        .evaluate((row) => {
          row.style.minHeight = "325px";
        });
      expect(await anchor()).toEqual(atlas);
      await page.setViewportSize({ width, height: 470 });
      expect(await anchor()).toEqual(atlas);
      await page.setViewportSize({ width, height: 760 });

      await open();
      await choose(1);
      await view.getByText(/^luna-119\b/).waitFor();
      await view.evaluate((box) => {
        box.scrollTop = box.scrollHeight / 3;
      });
      const luna = await anchor();
      expect(luna.text).toContain("luna-");
      await open();
      await choose(0);
      await view.locator("li[aria-setsize='101']").first().waitFor();
      expect(await anchor()).toEqual(atlas);
      await open();
      await choose(1);
      await view
        .getByText(/^luna-/)
        .first()
        .waitFor();
      expect(await anchor()).toEqual(luna);

      // The legacy owner inherits a device-group hint from its peer. When
      // the bridge changes groups, don't show saved pages during a slow read.
      await signal("switch-group");
      await settle();
      await open();
      await choose(0);
      await view.locator("[data-live-reply]").waitFor();
      expect(await view.locator("li[aria-posinset]").count()).toBe(1);
      await signal("release");
      await view.locator("li[aria-setsize='21']").first().waitFor();
      const savedReply = view.getByText(/^atlas-118\b/);
      await savedReply.scrollIntoViewIfNeeded();
      expect(await archived.getAttribute("aria-expanded")).toBe("false");
      await signal("switch-group");
      await view.locator("li[aria-setsize='101']").first().waitFor();
      expect(await anchor()).toEqual(atlas);
      await view.press("End");
      await savedReply.scrollIntoViewIfNeeded();
      await view.getByText("Archived output").waitFor();
      await signal("hold");
      await previous.click();
      await view.getByText("Loading…").waitFor();
      await signal("save");
      await view.locator("[data-live-reply]").waitFor({ state: "detached" });
      await signal("release");
      await view.locator("li[aria-setsize='120']").first().waitFor();
      expect(await previous.count()).toBe(0);
      const rail = page.locator("[data-slot=preview-rail-item]");
      expect(await rail.count()).toBeLessThan(70);
      expect(await rail.and(page.locator('[tabindex="0"]')).count()).toBe(1);
      const target = await rail.first().boundingBox();
      expect(target?.width).toBeGreaterThanOrEqual(24);
      expect(target?.height).toBeGreaterThanOrEqual(24);
      async function cardFits() {
        await settle();
        return preview.evaluate((title) => {
          const card = title.closest("[data-slot=preview-rail-card]");
          const history = title.closest(".chat-history");
          const editor = document.querySelector("[data-chat-composer]");
          if (!card || !history || !editor) return false;
          const { top, bottom } = card.getBoundingClientRect();
          return (
            top >= history.getBoundingClientRect().top &&
            bottom <= editor.getBoundingClientRect().top
          );
        });
      }
      // Keep the pointer over a different tick while changing the keyboard
      // destination. Enter must activate the message shown in the preview.
      const current = rail.and(page.locator('[tabindex="0"]'));
      if (!compact) await current.hover();
      await current.press("End");
      await preview.filter({ hasText: "Streaming" }).waitFor();
      await page.keyboard.press("Enter");
      await view.getByText(/^Streaming more/).waitFor();
      await view.locator("li[aria-posinset='120'] .katex").waitFor();
      await settle();
      expect(await atEnd()).toBeLessThanOrEqual(1);
      expect(await cardFits()).toBe(true);
      await page.keyboard.press("Home");
      await preview.filter({ hasText: /^atlas-1\b/ }).waitFor();
      await page.keyboard.press("Enter");
      await view.getByText(/^atlas-1\b/).waitFor();
      expect(await cardFits()).toBe(true);
      await view.evaluate((box) => {
        const first = box.querySelector("li[aria-posinset]");
        if (!first) throw Error("Missing row to select");
        const range = document.createRange();
        range.selectNodeContents(first);
        const selection = document.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        box.scrollTop = box.scrollHeight / 2;
      });
      await settle();
      const selection = await page.evaluate(() => getSelection()?.toString());
      expect(selection).toContain("atlas-1");
      expect(selection).toContain("\\(x_i\\)");
      expect(await rail.and(page.locator(":focus")).count()).toBe(1);
      await page.evaluate(() => getSelection()?.removeAllRanges());
      await settle();
      expect(await view.getByText(/^atlas-1\b/).count()).toBe(0);
      await view.press("End");
      await settle();
      expect(await atEnd()).toBeLessThanOrEqual(1);
      await view.press("Home");
      await settle();
      expect(await view.evaluate((box) => box.scrollTop)).toBe(0);
      await page.getByRole("button", { name: "Jump to latest" }).click();
      await settle();
      expect(await atEnd()).toBeLessThanOrEqual(1);

      // The owner can replace a page while offline without changing the
      // count or timestamp. Don't expose bookmarked text or actions until
      // both the tail and the distant reading position have been checked.
      await view.evaluate((box) => {
        box.scrollTop = box.scrollHeight / 4;
      });
      const old = await anchor();
      const id = Number(old.text?.match(/atlas-(\d+)/)?.[1]);
      expect(id).toBeGreaterThan(10);
      expect(id).toBeLessThan(69);
      // Changing only the other computer must not interrupt this reader.
      const selected = await view
        .getByText(new RegExp(`^atlas-${id}\\b`))
        .evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const selection = getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          return selection?.toString();
        });
      expect(selected).toContain(`atlas-${id}`);
      await signal("hold-owner");
      for (let i = 0; i < 2; i++) {
        await signal("toggle-peer");
        await settle();
        expect(
          await view.evaluate(
            (box, text) => ({
              reads: document.body.dataset.ownerReads,
              selected: getSelection()?.toString(),
              visible: !!text && box.textContent?.includes(text),
            }),
            selected,
          ),
        ).toEqual({ reads: "0", selected, visible: true });
        expect(await anchor()).toEqual(old);
      }
      await signal("release");
      await page.evaluate(() => getSelection()?.removeAllRanges());
      await open();
      await choose(1);
      await view
        .getByText(/^luna-/)
        .first()
        .waitFor();
      await signal("offline");
      await settle();
      await signal("replace");
      await settle();
      await signal("hold");
      await open();
      await choose(0);
      await page.waitForFunction(
        () => document.body.dataset.reads?.split(",").length === 2,
      );
      await settle();
      expect(await view.getByText(/^atlas-/).count()).toBe(0);
      expect(
        await view.getByRole("button", { name: "Copy response" }).count(),
      ).toBe(0);
      expect(await page.evaluate(() => document.body.dataset.reads)).toBe(
        `tail,${id + 11}`,
      );
      await signal("release");
      await view.locator("li[aria-setsize='40']").first().waitFor();
      const fresh = await anchor();
      expect(fresh.text).toContain(`atlas-${id} new`);
      expect(fresh.offset).toBe(old.offset);

      // An interrupted gap read must retry the same cursor. The first
      // successful read starts at the next row, not at the tail.
      await view.evaluate((box) => {
        box.scrollTop = box.scrollHeight * 0.43;
      });
      const more = view.getByRole("button", {
        name: `Load more (${90 - id} remaining)`,
      });
      await more.scrollIntoViewIfNeeded();
      const start = await anchor();
      await signal("fail");
      await more.press("Enter");
      await view.getByRole("alert").waitFor();
      await view.getByRole("button", { name: "Try again" }).press("Enter");
      await view.locator("li[aria-setsize='60']").first().waitFor();
      expect(await anchor()).toEqual(start);
      expect(
        await view.getByText(new RegExp(`^atlas-${id + 11} new`)).count(),
      ).toBe(1);
      expect(await view.evaluate((box) => document.activeElement === box)).toBe(
        true,
      );
      await view.press("End");
      await settle();
      expect(await atEnd()).toBeLessThanOrEqual(1);
      // Both notifications can reach the same React commit.
      await signal("hold-owner");
      await page.evaluate(() => {
        window.dispatchEvent(new Event("offline"));
        window.dispatchEvent(new Event("replace"));
      });
      await settle();
      expect(await page.evaluate(() => document.body.dataset.ownerReads)).toBe(
        "1",
      );
      expect(await view.getByText(/^atlas-/).count()).toBe(0);
      expect(await view.getByText(/^Streaming/).count()).toBe(0);
      expect(
        await view.getByRole("button", { name: "Copy response" }).count(),
      ).toBe(0);
      await signal("release");
      await view.getByText("Fresh owner response", { exact: true }).waitFor();
      await view.getByText(/^atlas-118\b/).waitFor();
      await settle();
      expect(await atEnd()).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30000,
);
