import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Action, Json, NetworkView } from "@inf.codes/plugin-sdk/state";
import { chromium, type Page } from "playwright-core";
import { revealChatActions } from "./fixtures/toolbar";

const route = "#/settings/push-notifications/notifications";

async function open(page: Page, mobile: boolean) {
  const desktop = "https://tauri.localhost";
  const html: string = require("../dist-mobile/page.js");
  await page.route("**/*", (request) => {
    const url = new URL(request.request().url());
    if (mobile && url.href === appOrigin)
      return request.fulfill({
        contentType: "text/html",
        body: html.replace(channelMarker, "push").replace(localeMarker, "ru"),
      });
    if (mobile || url.origin !== desktop) return request.abort();
    return request.fulfill({
      path: join(
        import.meta.dir,
        "../dist",
        url.pathname === "/" ? "index.html" : url.pathname,
      ),
    });
  });
  await page.addInitScript((phone) => {
    const plugin = "push-notifications";
    const chatId = "shared";
    const settings = {
      desktopEnabled: true,
      mobileEnabled: true,
      webEnabled: true,
      activeDeviceFirst: false,
      defaultLevel: "all",
      childLevel: "input-only",
    };
    const owners = ["desk", "office"];
    const events: Record<string, Json[]> = { desk: [], office: [] };
    const levels: Record<string, string> = {};
    let display: (view: NetworkView) => void;
    let tap: (data: unknown) => void;
    let revision = 0;
    let group = "a";
    const offline = new Set<string>();
    let enabled = false;
    let focused = true;
    const calls: Json[] = [];
    function record(item: Json) {
      calls.push(item);
      document.body.dataset.calls = JSON.stringify(calls);
    }
    const render = () => {
      revision++;
      const machine = (id: string) => ({
        online: !offline.has(id),
        snapshot: {
          revision,
          plugins: {
            window: { focused },
            settings: id === "desk" ? { scope: group.repeat(64) } : null,
            chats: [
              {
                id: chatId,
                title: `${id} chat`,
                messageCount: 1,
                updatedAt: 33,
              },
            ],
            [plugin]: {
              settings: { ...settings },
              levels: { [chatId]: levels[id] ?? "inherit" },
              events: [...events[id]],
            },
          },
        },
      });
      display({
        local: phone ? null : "desk",
        nodes: { desk: machine("desk"), office: machine("office") },
      });
    };
    function dispatch(target: string, action: Action): Json {
      if (action.action === "messages") return { messages: [], hasMore: false };
      if (action.plugin === "window" && action.action === "focus") {
        focused = true;
        record({ focus: target });
        render();
      }
      if (action.plugin !== plugin) return null;
      const payload = (action.payload ?? {}) as Record<string, Json>;
      if (action.action === "device") {
        if (payload.operation === "enable") enabled = true;
        if (payload.operation === "disable") enabled = false;
        if (payload.operation !== "status") record({ target, ...payload });
        return { enabled, permission: enabled ? "granted" : "default" };
      }
      if (action.action === "chat") {
        if (typeof payload.level === "string") {
          levels[target] = payload.level;
          record({ target, ...payload });
          render();
        }
        const own = levels[target] ?? "inherit";
        return { own, effective: own === "inherit" ? "all" : own };
      }
      if (action.action === "list") {
        if (phone || target !== "desk") throw Error("nonlocal list");
        return [
          {
            id: "phone",
            label: "Test phone",
            platform: "ios",
            phone: null,
            tokenSuffix: "abcdef",
          },
        ];
      }
      record({ target, method: action.action, ...payload });
      if (action.action === "configure") {
        Object.assign(settings, payload);
        render();
        return { ...settings };
      }
      if (action.action === "test") return { channels: [payload.channel] };
      return true;
    }

    window.addEventListener("fixture", (e) => {
      const detail = (e as CustomEvent).detail;
      if (detail.tap) {
        if (phone)
          window.__infReceive?.({
            type: "notification",
            nodeId: detail.tap,
            chatId,
          });
        else
          tap({
            actionId: "tap",
            notification: { id: Number(document.body.dataset.banner) },
          });
        return;
      }
      if (typeof detail.focus === "boolean") focused = detail.focus;
      if (detail.group) group = detail.group;
      if (owners.includes(detail.node)) {
        if (detail.online === false) offline.add(detail.node);
        if (detail.online === true) offline.delete(detail.node);
        events[detail.node] = detail.id
          ? [
              {
                id: detail.id.repeat(32),
                chatId,
                kind: "finished",
                channels: detail.pending ? [] : ["desktop", "mobile"],
              },
            ]
          : [];
      }
      render();
    });
    if (phone) {
      display = (view) => window.__infReceive?.({ type: "view", view });
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage = JSON.parse(raw);
          if (message.type === "ready") return render();
          if (message.type === "dispatch")
            window.__infReceive?.({
              type: "response",
              id: message.id,
              result: { Ok: dispatch(message.target, message.action) },
            });
        },
      };
    } else {
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          async invoke(
            command: string,
            args: {
              onUpdate: { onmessage(state: NetworkView): void };
              target: string;
              action: Action;
              handler: { onmessage(data: unknown): void };
              options: { id: number; title: string; body: string };
              notifications: { id: number }[];
            },
          ) {
            if (command === "subscribe") {
              display = (view) => args.onUpdate.onmessage(view);
              render();
            } else if (command === "dispatch")
              return dispatch(args.target, args.action);
            else if (command === "plugin:notification|is_permission_granted")
              return true;
            else if (command === "plugin:notification|register_listener")
              tap = (data) => args.handler.onmessage(data);
            else if (command === "plugin:notification|notify") {
              const { id, title, body } = args.options;
              document.body.dataset.banner = String(id);
              record({ title, body });
            } else if (command === "plugin:notification|remove_active") {
              record({ closed: args.notifications[0].id });
            }
          },
        },
      });
    }
  }, mobile);
  await page.goto(`${mobile ? appOrigin : `${desktop}/`}${route}`);
}

function fixture(page: Page, detail: Record<string, string | boolean>) {
  return page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent("fixture", { detail }));
  }, detail);
}

async function calls(page: Page): Promise<Json[]> {
  return page.evaluate(() => JSON.parse(document.body.dataset.calls ?? "[]"));
}

test("desktop taps focus the local window and read only the source computer's chat", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      locale: "en",
      viewport: { width: 1160, height: 750 },
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await open(page, false);
    await page.getByText("Test phone", { exact: true }).waitFor();
    await fixture(page, { node: "office", id: "a" });
    await page.waitForFunction(() => !!document.body.dataset.banner);
    const id = Number(await page.locator("body").getAttribute("data-banner"));
    await fixture(page, {});
    await fixture(page, { tap: "office" });
    const bell = page.getByRole("button", { name: "Chat notifications" });
    await bell.waitFor();
    await page.waitForFunction(() =>
      document.body.dataset.calls?.includes('"read"'),
    );
    expect(await calls(page)).toEqual([
      { title: "inf.codes", body: "Your reply is ready" },
      { focus: "desk" },
      { closed: id },
      { target: "office", method: "read", id: "a".repeat(32) },
    ]);
    await fixture(page, { node: "office", id: "b", pending: true });
    await page.waitForFunction(() =>
      document.body.dataset.calls?.includes("b".repeat(32)),
    );
    await fixture(page, { node: "office", id: "b" });
    await fixture(page, { node: "desk", id: "c" });
    await page.waitForFunction(
      (previous) => Number(document.body.dataset.banner) !== previous,
      id,
    );
    expect((await calls(page)).slice(4)).toEqual([
      { target: "office", method: "read", id: "b".repeat(32) },
      { title: "inf.codes", body: "Your reply is ready" },
    ]);
    await fixture(page, { node: "office", id: "d", focus: false });
    await page.waitForFunction(
      () => JSON.parse(document.body.dataset.calls ?? "[]").length === 7,
    );
    await fixture(page, { focus: true });
    await page.waitForFunction(() =>
      document.body.dataset.calls?.includes("d".repeat(32)),
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20_000);

test("phone opts in explicitly, tests only itself and opens the correct chat on a tap", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      locale: "ru",
      viewport: { width: 360, height: 760 },
      hasTouch: true,
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await open(page, true);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("Разрешить").waitFor();
    expect(await calls(page)).toEqual([]);
    await button("Разрешить").click();
    await button("Проверить").click();
    await page.getByText("Запрос на отправку принят.").waitFor();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.getByRole("switch", { name: "В браузеры" }).click();
    await button("Отключить").click();
    await button("Разрешить").waitFor();
    const chat = () => page.getByRole("heading", { name: "office chat" });
    await fixture(page, { node: "office", online: false });
    await fixture(page, { tap: "office" });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    expect(page.url()).toEndWith(route);
    await fixture(page, { tap: "desk" });
    const local = page.getByRole("heading", { name: "desk chat" });
    await local.waitFor();
    await fixture(page, { node: "office", online: true });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    expect(await local.isVisible()).toBe(true);
    // The old owner lacks its own scope. An offline tap must not navigate
    // to the same IDs in a different group published by its peer.
    await fixture(page, { node: "office", online: false });
    await fixture(page, { tap: "office" });
    await fixture(page, { group: "b" });
    await fixture(page, { node: "office", online: true });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    expect(await local.isVisible()).toBe(true);
    await fixture(page, { node: "office", online: false });
    await fixture(page, { tap: "office" });
    await fixture(page, { node: "office", online: true });
    await chat().waitFor();
    await revealChatActions(page);
    await button("Уведомления чата").click();
    const muted = page.getByRole("menuitemradio", { name: "Без уведомлений" });
    await muted.waitFor();
    await fixture(page, { group: "a" });
    await muted.waitFor({ state: "hidden" });
    await revealChatActions(page);
    await button("Уведомления чата").click();
    await muted.click();
    await page.getByTitle("Уведомления чата · Без уведомлений").waitFor();
    expect(await calls(page)).toEqual([
      { target: "desk", operation: "enable" },
      { target: "desk", method: "test", channel: "mobile" },
      { target: "desk", method: "configure", webEnabled: false },
      { target: "desk", operation: "disable" },
      { target: "office", chatId: "shared", level: "muted" },
    ]);
    await revealChatActions(page);
    await button("Уведомления чата").click();
    await page.getByRole("menuitem", { name: "Настройки уведомлений" }).click();
    await button("Разрешить").waitFor();
    expect(page.url()).toEndWith(route);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20_000);
