import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

async function openSettings(page: Page) {
  const html: string = require("../dist-mobile/page.js");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({
          contentType: "text/html",
          body: html
            .replace(channelMarker, "limits")
            .replace(localeMarker, "ru"),
        })
      : route.abort(),
  );
  await page.addInitScript(() => {
    const plugin = "concurrency-limit";
    let revision = 1;
    let enabled = true;
    let online = true;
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
      publish();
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
    const fixture = (event: string) =>
      page.evaluate((event) => window.dispatchEvent(new Event(event)), event);
    const fits = () =>
      global.evaluate((el) => {
        for (let row: Element | null = el; row; row = row.parentElement) {
          if (row.scrollWidth > row.clientWidth + 1) return false;
        }
        return true;
      });
    await openSettings(page);
    expect(await global.getAttribute("placeholder")).toBe("Без лимита");
    expect(await mac.inputValue()).toBe("2");
    expect(await field("Лимит на work").getAttribute("placeholder")).toBe(
      "Авто",
    );
    await page.getByText("Процессоров 32 · Лимит 16").waitFor();
    expect(await page.getByText("В работе 1 · В очереди 1").count()).toBe(2);
    expect(await fits()).toBe(true);

    await global.fill("10001");
    await global.press("Enter");
    await page
      .getByRole("alert")
      .getByText(/Введите целое число/)
      .waitFor();
    await global.fill("3");
    await fixture("fixture-edit");
    expect(await global.inputValue()).toBe("3");
    await global.press("Escape");
    expect(await global.inputValue()).toBe("5");
    await global.fill("0");
    await global.press("Enter");
    await page.getByText("Сохранено").first().waitFor();
    expect(await global.inputValue()).toBe("0");
    await mac.fill("");
    await mac.blur();
    await page.getByText("Процессоров 6 · Лимит 6").waitFor();
    await global.fill("");
    await global.blur();
    expect(await global.inputValue()).toBe("");

    await page.setViewportSize({ width: 1140, height: 800 });
    await fixture("fixture-edit");
    await fixture("fixture-offline");
    await page.getByText(/Новые запросы ждут подключения mac/).waitFor();
    expect(await fits()).toBe(true);
    await fixture("fixture-unknown");
    await global.fill("1");
    await global.press("Enter");
    await page.getByText(/Ответ не получен/).waitFor();
    await global.focus();
    await global.blur();
    await fixture("fixture-disable");
    await global.waitFor({ state: "detached" });
    await page.waitForURL("**/#/settings/settings/general");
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
    expect(
      JSON.parse(
        await page.evaluate(() => document.body.dataset.limitWrites ?? "[]"),
      ),
    ).toEqual([
      { target: "mac", payload: { globalLimit: 0 } },
      { target: "mac", payload: { hostId: "mac", limit: null } },
      { target: "mac", payload: { globalLimit: null } },
      { target: "work", payload: { globalLimit: 1 } },
    ]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 20_000);
