import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium } from "playwright-core";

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
            text: phase ? liveText : first,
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
                    plugins: { chats, providers: { items: [], turns } },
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
      const composer = await page.locator("[data-chat-composer]").boundingBox();
      expect(box && composer && box.y + box.height <= composer.y).toBe(true);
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

    async function dismiss() {
      await menu.getByText("Last agent — Claude", { exact: true }).waitFor();
      await menu.getByRole("menuitem", { name: "Rename" }).waitFor();
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      await page.waitForFunction(() =>
        document.activeElement?.textContent?.startsWith("Remote"),
      );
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
    await list
      .getByRole("button", { name: /^Actions for "Remote"/ })
      .dispatchEvent("click");
    await dismiss();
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
    await side.getByText("Inspector").click();
    const main = page.locator("main");
    await main.getByText("Started", { exact: true }).waitFor();
    expect(await input.count()).toBe(0);
    await advance();
    await main.getByText(/bun test/).waitFor();
    await main.locator("ol time").nth(2).waitFor();
    expect(await main.getByText(/view\.ts/).count()).toBe(1);
    expect(await main.getByText(/sibling-file/).count()).toBe(0);
    await main.getByText("Respond in the main chat").click();
    expect(await input.inputValue()).toBe("Keep me");

    await toggle.click();
    const strip = page.locator("[data-chat-composer] [data-agent-panel]");
    const agents = strip.getByRole("button", { name: /Subagents/ });
    const meter = strip.getByRole("button", { name: /Context window: 9%/ });
    await meter.waitFor();
    for (const width of [1100, 669, 320]) {
      await page.setViewportSize({ width, height: 660 });
      if (width < 768) {
        const gutter = width === 669 ? "40px" : "12px";
        const padding = await main
          .locator(".chat-viewport, [data-chat-composer]")
          .evaluateAll((els) =>
            els.map((el) => {
              const { paddingLeft, paddingRight } = getComputedStyle(el);
              return [paddingLeft, paddingRight];
            }),
          );
        expect(padding).toEqual([
          [gutter, gutter],
          [gutter, gutter],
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
      const [left, right] = await strip
        .locator("button:visible")
        .evaluateAll((buttons) =>
          buttons.map((el) => el.getBoundingClientRect().toJSON()),
        );
      expect(left.right).toBeLessThanOrEqual(right.left);
      expect(left.top).toBe(right.top);
      expect(left.bottom).toBe(right.bottom);
      expect(right.right).toBeLessThanOrEqual(width);
    }
    await meter.press("Enter");
    await strip.getByText("Free", { exact: true }).waitFor();
    expect(await agents.getAttribute("aria-expanded")).toBe("false");
    await page.keyboard.press("Escape");
    await agents.press("Enter");
    await strip.getByText("Inspector", { exact: true }).waitFor();
    expect(await meter.getAttribute("aria-expanded")).toBe("false");
    await agents.press("Enter");

    await page.getByRole("button", { name: "Show sidebar" }).click();
    const drawer = page.getByRole("dialog");
    await drawer.getByRole("button", { name: /Show subagents/ }).click();
    await drawer.getByText("Reviewer").click();
    await main.getByText("Looks good").waitFor();
    await drawer.waitFor({ state: "hidden" });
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
        let hold = false;
        let release: (() => void) | undefined;
        let text = "Streaming";
        const length = (node: string) =>
          119 + Number(saved && node === "atlas");
        function publish() {
          revision++;
          const node = (owner: string) => ({
            online: true,
            snapshot: {
              revision,
              plugins: {
                chats: Array.from({ length: 300 }, (_, i) => ({
                  id: String(i),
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
          publish();
        });
        window.addEventListener("hold", () => {
          hold = true;
        });
        window.addEventListener("save", () => {
          saved = true;
          publish();
        });
        window.addEventListener("release", () => release?.());
        window.ReactNativeWebView = {
          postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") return publish();
            if (message.type !== "dispatch") return;
            const { id, target, action } = message;
            const send = (Ok: Json) =>
              window.__infReceive?.({ type: "response", id, result: { Ok } });
            if (action.action !== "messages") return send(null);
            const { before } = action.payload as { before?: number };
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
                      : `${target}-${id}${" line".repeat(id % 9)}`,
                };
              },
            );
            const respond = () => send({ messages, hasMore: first > 1 });
            if (before && hold) release = respond;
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
      await search.fill("Chat 299");
      await sidebar.getByText("Chat 299", { exact: true }).first().waitFor();
      expect(await chats.count()).toBe(2);
      await search.fill("");
      await choose(0);
      const view = page.getByRole("region", { name: "Messages" });
      const previous = view.getByRole("button", {
        name: "Show earlier messages",
      });
      const signal = (name: string) =>
        page.evaluate((name) => window.dispatchEvent(new Event(name)), name);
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
      async function anchor() {
        await settle();
        return view.evaluate((box) => {
          const y = box.getBoundingClientRect().top;
          const row = Array.from(
            box.querySelectorAll("li[aria-posinset]"),
          ).find((row) => row.getBoundingClientRect().bottom > y);
          if (!row) throw Error("No visible message");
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
      await previous.waitFor();
      await settle();
      expect(await atEnd()).toBeLessThanOrEqual(1);
      // An open preview follows text mutations without waiting for a resize.
      const liveTick = page.locator("[data-slot=preview-rail-item]").last();
      if (compact) await liveTick.tap();
      else await liveTick.hover();
      const preview = page.locator("[data-slot=preview-rail-title]");
      await preview.waitFor();
      expect(await preview.textContent()).toContain("Streaming");
      await signal("token");
      await preview.filter({ hasText: "Streaming more" }).waitFor();
      if (compact) await view.tap();
      else await page.mouse.move(0, 0);
      const first = view.getByText(/^atlas-100\b/);
      await view.evaluate((box) => {
        box.scrollTop = 0;
      });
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

      await open();
      await choose(0);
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
      await rail.first().press("End");
      await page.keyboard.press("Enter");
      await view.getByText(/^Streaming more/).waitFor();
      await settle();
      expect(await atEnd()).toBeLessThanOrEqual(1);
      expect(await cardFits()).toBe(true);
      await page.keyboard.press("Home");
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
      expect(await page.evaluate(() => getSelection()?.toString())).toContain(
        "atlas-1",
      );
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
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30000,
);
