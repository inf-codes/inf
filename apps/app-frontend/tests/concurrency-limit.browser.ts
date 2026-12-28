import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Locator, type Page } from "playwright-core";

async function openSettings(page: Page, locale = "ru") {
  const html: string = require("../dist-mobile/page.js");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({
          contentType: "text/html",
          body: html
            .replace(channelMarker, "limits")
            .replace(localeMarker, locale),
        })
      : route.abort(),
  );
  await page.addInitScript(() => {
    const plugin = "concurrency-limit";
    let revision = 1;
    let enabled = true;
    let online = true;
    let stale = false;
    let pending = false;
    let defer = false;
    let uncertain = false;
    let globalLimit: number | null = null;
    let local: number | null = 2;
    const turn = {
      id: "turn",
      provider: "test",
      status: "queued",
      queue: { position: 1, scope: "coordinator", node: "mac" },
    };
    const writes: Json[] = [];
    const settings = () => ({
      revision,
      writer: "mac",
      maxRunning: 16,
      globalLimit,
      hostOverrides: local === null ? [] : [{ hostId: "mac", limit: local }],
    });
    const publish = () => {
      revision++;
      const machine = (id: string) => ({
        online: id === "work" || online,
        snapshot: {
          revision,
          plugins: {
            chats:
              id === "work"
                ? [
                    {
                      id: "b",
                      title: "Задание",
                      messageCount: 1,
                      updatedAt: Date.now(),
                    },
                  ]
                : [],
            [plugin]: {
              ...settings(),
              revision: stale && id === "work" ? revision - 1 : revision,
              availableParallelism: id === "mac" ? 6 : 32,
            },
            providers: {
              items: [],
              turns: { a: { status: "waiting" }, b: turn },
            },
            plugins: {
              [plugin]: {
                manifest: {
                  api: 1,
                  id: plugin,
                  title: plugin,
                  version: "1.0.0",
                  slot: null,
                  calls: [],
                  methods: ["configuration", "update"],
                },
                required: false,
                digest: null,
                revision,
                writer: "mac",
                status: enabled ? "enabled" : "disabled",
              },
            },
          },
        },
      });
      window.__infReceive?.({
        type: "view",
        view: {
          local: null,
          nodes: { mac: machine("mac"), work: machine("work") },
        },
      });
    };
    window.addEventListener("fixture-edit", () => {
      globalLimit = 5;
      publish();
    });
    window.addEventListener("fixture-offline", () => {
      online = false;
      stale = false;
      publish();
    });
    window.addEventListener("fixture-stale", () => {
      online = false;
      stale = true;
      publish();
    });
    window.addEventListener("fixture-hold", () => {
      pending = true;
    });
    window.addEventListener("fixture-defer", () => {
      defer = true;
    });
    window.addEventListener("fixture-unknown", () => {
      uncertain = true;
    });
    window.addEventListener("fixture-disable", () => {
      enabled = false;
      publish();
    });
    window.ReactNativeWebView = {
      postMessage(raw) {
        const message: PageMessage = JSON.parse(raw);
        if (message.type === "ready") return publish();
        if (message.type !== "dispatch") return;
        const { target, action, id } = message;
        if (action.plugin !== plugin) {
          let result: Json = null;
          if (action.plugin === "plugins" && action.action === "enable") {
            if (
              target !== "work" ||
              (action.payload as { id: string }).id !== plugin
            )
              throw Error("Wrong plugin or computer");
            enabled = true;
            publish();
          }
          if (action.action === "messages")
            result = {
              messages: [
                {
                  id: 1,
                  turnId: turn.id,
                  role: "user",
                  createdAt: 1,
                  text: "Запрос",
                },
              ],
              hasMore: false,
            };
          if (action.action === "details") result = turn;
          if (action.action === "cancel") {
            document.body.dataset.cancel = JSON.stringify({ target, action });
            turn.status = "cancelled";
            result = true;
            publish();
          }
          window.__infReceive?.({
            type: "response",
            id,
            result: { Ok: result },
          });
          return;
        }
        if (!enabled || action.action !== "update")
          throw Error("Unexpected limit request");
        const payload = action.payload as Record<string, Json>;
        writes.push({ target, payload });
        document.body.dataset.limitWrites = JSON.stringify(writes);
        if (pending) {
          pending = false;
          window.addEventListener(
            "fixture-fail",
            () => {
              window.__infReceive?.({
                type: "response",
                id,
                result: { Err: "invalid_payload" },
              });
            },
            { once: true },
          );
          return;
        }
        if (uncertain) {
          window.__infReceive?.({
            type: "response",
            id,
            result: { Err: "outcome_unknown" },
          });
          return;
        }
        if (payload.hostId === "mac") local = payload.limit as number | null;
        else globalLimit = payload.globalLimit as number | null;
        if (defer) {
          defer = false;
          revision++;
          const reply = settings();
          window.addEventListener(
            "fixture-deliver",
            () => {
              window.__infReceive?.({
                type: "response",
                id,
                result: { Ok: reply },
              });
            },
            { once: true },
          );
          return;
        }
        // A reply may reach the phone before its next group update.
        if (globalLimit === 0) revision++;
        else publish();
        window.__infReceive?.({
          type: "response",
          id,
          result: { Ok: settings() },
        });
      },
    };
  });
  await page.goto(appOrigin);
  await page.evaluate(() => {
    location.hash = "/settings/concurrency-limit/configuration";
  });
}

function fixture(page: Page, event: string) {
  return page.evaluate(
    (event) => window.dispatchEvent(new Event(event)),
    event,
  );
}

function writes(page: Page) {
  return page.evaluate(() =>
    JSON.parse(document.body.dataset.limitWrites ?? "[]"),
  );
}

function fullyVisible(locator: Locator) {
  return locator.evaluate((element) => {
    const { left, top, bottom } = element.getBoundingClientRect();
    return [top + 1, bottom - 1].every((y) =>
      element.contains(document.elementFromPoint(left + 1, y)),
    );
  });
}

test("manual limits keep their draft through a failed save and show the actual ceiling", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
      isMobile: true,
      hasTouch: true,
    });
    page.setDefaultTimeout(4000);
    await openSettings(page, "en");
    const group = page.getByRole("group", { name: "Limit on mac" });
    const field = group.getByRole("textbox");
    const auto = group.getByRole("button", { name: /Auto/ });
    const save = group.getByRole("button", { name: /Save/ });
    const error = page.getByRole("alert");

    await field.tap();
    // The native shell shrinks the WebView above the software keyboard.
    await page.setViewportSize({ width: 320, height: 350 });
    await field.fill("10001");
    await field.press("Enter");
    await error.getByText(/Enter a whole number/).waitFor();
    expect(await field.getAttribute("aria-invalid")).toBe("true");
    expect(await field.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    expect(await fullyVisible(error)).toBe(true);
    expect(await writes(page)).toEqual([]);

    await fixture(page, "fixture-hold");
    await field.fill("10000");
    await save.tap();
    expect(await group.getAttribute("aria-busy")).toBe("true");
    expect(await field.isDisabled()).toBe(true);
    expect(await auto.isDisabled()).toBe(true);
    await fixture(page, "fixture-edit");
    await fixture(page, "fixture-fail");
    await error.getByText(/Could not save/).waitFor();
    expect(await fullyVisible(error)).toBe(true);
    expect(await field.inputValue()).toBe("10000");
    await field.focus();
    await field.blur();
    const edit = { target: "mac", payload: { hostId: "mac", limit: 10_000 } };
    expect(await writes(page)).toEqual([edit]);

    await field.press("Enter");
    await page.getByText(/Set to 10000, capped at 16/).waitFor();
    expect(await field.inputValue()).toBe("10000");
    await field.fill("0");
    await field.press("Shift+Tab");
    await page.keyboard.press("Space");
    await group.getByRole("button", { name: /Auto/, pressed: true }).waitFor();
    await page.getByText("Limit 6 · 1 running · 1 queued").waitFor();
    expect(await writes(page)).toEqual([
      edit,
      edit,
      { target: "mac", payload: { hostId: "mac", limit: null } },
    ]);
  } finally {
    await browser.close();
  }
}, 15_000);

test("a late computer reply cannot undo a newer group pause before the snapshot arrives", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await openSettings(page, "en");
    const mac = page.getByRole("group", { name: "Limit on mac" });
    const overall = page.getByRole("group", { name: "Overall limit" });
    await mac.getByRole("button", { name: /Auto/ }).click();
    await mac.getByRole("button", { name: /Set limit/ }).click();
    await fixture(page, "fixture-defer");
    await mac.getByRole("textbox").fill("4");
    await mac.getByRole("textbox").press("Enter");
    expect(await mac.getAttribute("aria-busy")).toBe("true");
    await overall.getByRole("button", { name: /Set limit/ }).click();
    await overall.getByRole("textbox").fill("0");
    await overall.getByRole("button", { name: /Save/ }).click();
    await page.getByText("Paused", { exact: true }).waitFor();
    await fixture(page, "fixture-deliver");
    await page
      .getByText("Saving…", { exact: true })
      .waitFor({ state: "detached" });
    expect(await overall.getByRole("textbox").inputValue()).toBe("0");
    expect(await mac.getByRole("textbox").inputValue()).toBe("4");
    expect(await writes(page)).toEqual([
      { target: "mac", payload: { hostId: "mac", limit: null } },
      { target: "mac", payload: { hostId: "mac", limit: 4 } },
      { target: "mac", payload: { globalLimit: 0 } },
    ]);
  } finally {
    await browser.close();
  }
}, 15_000);

test("limits round-trip on mobile and desktop without losing edits or repeating uncertain actions", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
      hasTouch: true,
      isMobile: true,
    });
    page.setDefaultTimeout(4000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const field = (name: string) =>
      page.getByRole("textbox", { name, exact: true });
    const global = field("Общий лимит");
    const mac = field("Лимит на mac");
    const group = (name: string) =>
      page.getByRole("group", { name, exact: true });
    const overall = group("Общий лимит");
    const setLimit = overall.getByRole("button", { name: /Задать/ });
    const unlimited = overall.getByRole("button", { name: /Без лимита/ });
    const auto = group("Лимит на mac").getByRole("button", { name: /Авто/ });
    const fits = () =>
      page
        .getByRole("main")
        .getByRole("group")
        .evaluateAll((groups) => {
          const x = groups[0].getBoundingClientRect().left;
          for (const group of groups) {
            if (group.getBoundingClientRect().left !== x) return false;
            for (
              let row: Element | null = group;
              row;
              row = row.parentElement
            ) {
              if (row.scrollWidth > row.clientWidth + 1) return false;
            }
          }
          return true;
        });
    await openSettings(page);
    expect(await unlimited.getAttribute("aria-pressed")).toBe("true");
    expect(await global.count()).toBe(0);
    expect(await mac.inputValue()).toBe("2");
    expect(await auto.getAttribute("aria-pressed")).toBe("false");
    await group("Лимит на work")
      .getByRole("button", { name: /Авто/, pressed: true })
      .waitFor();
    await page.getByText("Лимит 16 · 1 в работе · 1 в очереди").waitFor();
    expect(await page.getByText(/1 в работе · 1 в очереди/).count()).toBe(2);
    expect(await fits()).toBe(true);

    await setLimit.tap();
    await page.locator("input:focus").waitFor();
    expect(await global.inputValue()).toBe("");
    await global.blur();
    await setLimit.waitFor();
    await setLimit.press("Enter");
    await page.locator("input:focus").waitFor();
    await global.fill("10001");
    await global.press("Enter");
    await page
      .getByRole("alert")
      .getByText(/Введите целое число/)
      .waitFor();
    await global.fill("3");
    await fixture(page, "fixture-edit");
    expect(await global.inputValue()).toBe("3");
    await global.press("Escape");
    expect(await global.inputValue()).toBe("5");
    expect(await writes(page)).toEqual([]);
    await global.fill("0");
    await global.press("Enter");
    await page.getByText("Сохранено").first().waitFor();
    expect(await global.inputValue()).toBe("0");
    await mac.fill("0");
    await mac.blur();
    await page.getByText("Пауза · 1 в работе · 1 в очереди").waitFor();
    await mac.fill("");
    await mac.blur();
    expect(await mac.inputValue()).toBe("0");
    await mac.fill("9");
    await auto.tap();
    await page.getByText("Лимит 6 · 1 в работе · 1 в очереди").waitFor();
    expect(await auto.getAttribute("aria-pressed")).toBe("true");
    await unlimited.tap();
    await setLimit.waitFor();
    expect(await unlimited.getAttribute("aria-pressed")).toBe("true");

    await page.setViewportSize({ width: 1140, height: 800 });
    await fixture(page, "fixture-edit");
    await fixture(page, "fixture-stale");
    await page.getByText(/Нет связи с компьютером/).waitFor();
    expect(await global.isDisabled()).toBe(true);
    expect(await auto.isDisabled()).toBe(true);
    await fixture(page, "fixture-offline");
    await page.getByText(/Новые запросы ждут подключения mac/).waitFor();
    expect(await fits()).toBe(true);
    await fixture(page, "fixture-unknown");
    await global.fill("1");
    await global.press("Enter");
    await page.getByText(/Ответ не получен/).waitFor();
    await global.focus();
    await global.blur();
    await fixture(page, "fixture-disable");
    await global.waitFor({ state: "detached" });
    await page.waitForURL("**/#/settings/devices/machines");
    await page.evaluate(() => {
      location.hash = "/plugins";
    });
    await page.getByRole("searchbox").fill("concurrency-limit");
    const toggle = page.getByRole("switch", { name: "Параллельные запуски" });
    expect(await toggle.isChecked()).toBe(false);
    await toggle.click();
    await page
      .locator('[role="switch"][aria-checked="true"]:visible')
      .waitFor();
    await page.evaluate(() => {
      location.hash = "/";
    });
    const sidebar = page.locator(".workspace-sidebar");
    await sidebar.getByText("В очереди", { exact: true }).waitFor();
    await sidebar.getByText("Задание", { exact: true }).click();
    await page
      .getByText(/В очереди на work, № 1 · Ждём подключения mac/)
      .waitFor();
    await page
      .getByRole("button", { name: "Отменить запрос в очереди" })
      .click();
    await page.getByText("Остановлено", { exact: true }).waitFor();
    expect(
      JSON.parse(
        await page.evaluate(() => document.body.dataset.cancel ?? "null"),
      ),
    ).toEqual({
      target: "work",
      action: {
        plugin: "providers",
        action: "cancel",
        payload: { id: "b", turnId: "turn" },
      },
    });
    expect(await writes(page)).toEqual([
      { target: "mac", payload: { globalLimit: 0 } },
      { target: "mac", payload: { hostId: "mac", limit: 0 } },
      { target: "mac", payload: { hostId: "mac", limit: null } },
      { target: "mac", payload: { globalLimit: null } },
      { target: "work", payload: { globalLimit: 1 } },
    ]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20_000);
