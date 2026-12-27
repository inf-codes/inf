import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

async function fixture(page: Page) {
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
    let enabled = true;
    let installed = true;
    const plugin = "provider-limits";
    const publish = () => {
      const revision = !installed ? 3 : enabled ? 1 : 2;
      const machine = {
        online: true,
        snapshot: {
          revision,
          plugins: {
            chats: [],
            terminal: { revision, count: 0 },
            providers: {
              items: ["Codex", "Claude", "Pi", "Local"].map((name) => ({
                id: name.toLowerCase(),
                name,
                kind: name === "Local" ? "acp" : name.toLowerCase(),
                enabled: name !== "Local",
                available: installed && name !== "Pi",
                bridge: true,
              })),
              turns: {},
            },
            plugins: {
              [plugin]: {
                manifest: {
                  api: 1,
                  id: plugin,
                  title: plugin,
                  version: "1.0.0",
                  slot: "chat-list.footer",
                  calls: ["providers.usage"],
                  methods: [],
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
      };
      window.__infReceive?.({
        type: "view",
        view: { local: null, nodes: { mac: machine, pc: machine } },
      });
    };
    window.addEventListener("disable-limits", () => {
      enabled = false;
      publish();
    });
    window.addEventListener("no-installed-agents", () => {
      installed = false;
      publish();
    });
    const usage: string[] = [];
    window.ReactNativeWebView = {
      postMessage(raw) {
        const message: PageMessage = JSON.parse(raw);
        if (message.type === "ready") return publish();
        if (message.type !== "dispatch") return;
        const { target, action, id } = message;
        const reply = (Ok: Json) =>
          window.__infReceive?.({ type: "response", id, result: { Ok } });
        const {
          id: agent,
          name,
          value,
        } = (action.payload ?? {}) as Record<string, Json>;
        if (action.action === "usage") {
          const label = [target, agent].join("/");
          usage.push(label);
          document.body.dataset.usage = usage.join(",");
          const report = () =>
            reply({
              supported: true,
              usage: {
                status: "ok",
                accountEmail: "private@example.test",
                windows: [{ label, usedPercent: 40 }],
              },
            });
          if (usage.length === 1)
            window.addEventListener("late-reply", report, { once: true });
          else report();
        } else if (
          action.action === "set-env" &&
          target === "mac" &&
          agent === "codex" &&
          name === "DEMO_API_KEY"
        ) {
          reply(value === null ? [] : value === "test-value" ? [name] : null);
        } else reply([]);
      },
    };
  });
  await page.goto(appOrigin);
}

test("the sidebar dividers meet the header and collapsed terminal on both sides of the mobile bar", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 951, height: 669 },
      hasTouch: true,
      isMobile: true,
    });
    await fixture(page);
    const limits = page.getByRole("button", { name: "Лимиты", exact: true });
    page.setDefaultTimeout(4000);
    await limits.waitFor();
    for (const edge of ["none", "right", "left"] as const) {
      await page.evaluate(
        (edge) =>
          window.__infReceive?.({
            type: "bar",
            placement:
              edge === "none"
                ? { edge }
                : {
                    edge,
                    inset: 84,
                    offset: 12,
                    width: 48,
                    top: 120,
                    bottom: 20,
                  },
          }),
        edge,
      );
      const divider = (selector: string) =>
        page
          .locator(selector)
          .evaluate((el) => el.getBoundingClientRect().right);
      expect(await divider(".workspace-navigation")).toBe(
        await divider(".workspace-sidebar"),
      );
      const limitsTop = await limits.evaluate(
        (el) => el.parentElement?.getBoundingClientRect().top,
      );
      const terminal = await page.locator(".terminal-panel").boundingBox();
      expect(limitsTop).toBe(terminal?.y);
    }
  } finally {
    await browser.close();
  }
}, 15000);

test("limits open on demand, isolate machines and respect plugin disablement; provider settings expose ENV only", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
      hasTouch: true,
      isMobile: true,
    });
    page.setDefaultTimeout(3500);
    await fixture(page);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const signal = (event: string) =>
      page.evaluate((name) => window.dispatchEvent(new Event(name)), event);
    const calls = () => page.evaluate(() => document.body.dataset.usage);
    await page.locator(".workspace-navigation button").first().tap();
    await button("Лимиты").waitFor();
    expect(await calls()).toBeUndefined();
    await button("Лимиты").tap();
    const dialog = page.getByRole("dialog", { name: "Лимиты провайдеров" });
    await dialog.getByText("Загружаем…").waitFor();
    await dialog.getByRole("combobox", { name: "Компьютер" }).tap();
    await page.getByRole("option", { name: /pc/i }).tap();
    await dialog.getByText("pc/codex").waitFor();
    await signal("late-reply");
    await dialog.getByRole("combobox", { name: "Провайдер" }).tap();
    await page.getByRole("option", { name: "Claude" }).tap();
    await dialog.getByText("pc/claude").waitFor();
    await button("Обновить лимиты").tap();
    await page.waitForFunction(
      () => document.body.dataset.usage?.split(",").length === 4,
    );
    expect(await calls()).toBe("mac/codex,pc/codex,pc/claude,pc/claude");
    expect(await dialog.innerText()).not.toContain("private@example.test");
    expect(await dialog.innerText()).not.toContain("mac/codex");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await signal("disable-limits");
    await button("Лимиты").waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      location.hash = "/settings/providers/models";
    });
    await page.getByRole("switch", { name: "Local" }).waitFor();
    expect(await page.getByText("Pi", { exact: true }).count()).toBe(0);
    expect(await button("Переменные ENV для Local").count()).toBe(0);
    await button("Переменные ENV для Codex").tap();
    await page.getByLabel("Имя переменной").fill("DEMO_API_KEY");
    expect(await page.getByRole("tab").count()).toBe(0);
    const value = page.getByLabel("Значение", { exact: true });
    expect(await value.getAttribute("type")).toBe("password");
    await value.fill("test-value");
    await button("Добавить").tap();
    await button("Удалить DEMO_API_KEY").waitFor();
    expect(await value.inputValue()).toBe("");
    expect(
      await page.evaluate(() => JSON.stringify(localStorage)),
    ).not.toContain("test-value");
    await button("Удалить DEMO_API_KEY").tap();
    await button("Удалить").tap();
    await page
      .getByText("DEMO_API_KEY", { exact: true })
      .waitFor({ state: "detached" });
    await signal("no-installed-agents");
    await page.getByText(/Агенты не найдены/).waitFor();
    expect(await button("Переменные ENV для Codex").count()).toBe(0);
    expect(await button("Проверить наличие CLI").isEnabled()).toBe(true);
    expect(await calls()).toBe("mac/codex,pc/codex,pc/claude,pc/claude");
  } finally {
    await browser.close();
  }
}, 20000);
