import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

async function fixture(page: Page, locale = "ru") {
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
    let enabled = true;
    let installed = true;
    let group = "a";
    const plugin = "provider-limits";
    const publish = () => {
      const revision = !installed ? 3 : enabled ? 1 : 2;
      const machine = {
        online: true,
        snapshot: {
          revision,
          plugins: {
            settings: { scope: group.repeat(64) },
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
    window.addEventListener("switch-group", () => {
      group = group === "a" ? "b" : "a";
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
          const windowLabel = group === "a" ? label : `next/${label}`;
          usage.push(label);
          document.body.dataset.usage = usage.join(",");
          const report = () =>
            reply({
              supported: true,
              usage: {
                status: "ok",
                accountEmail: "private@example.test",
                windows: [{ label: windowLabel, usedPercent: 40 }],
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

test("the sidebar owns one icon trigger with a stable hit area, tooltip and keyboard focus", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 780 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    await fixture(page, "en");
    const actions = page.locator("[data-chat-list-actions]");
    const limits = actions.getByRole("button", { name: "Limits", exact: true });
    const tooltip = page.getByRole("tooltip");
    const popup = page.getByRole("dialog", { name: "Provider limits" });
    const measure = () =>
      limits.evaluate((button) => {
        const bar = button.parentElement;
        const gear = document.querySelector(
          '.workspace-rail button[aria-label="Settings"] svg',
        );
        const icon = button.querySelector("svg");
        if (!bar || !icon || !gear) throw Error("Missing sidebar controls");
        const { top, bottom, width, height } = button.getBoundingClientRect();
        const bounds = bar.getBoundingClientRect();
        const center = (node: Element) => {
          const box = node.getBoundingClientRect();
          return box.top + box.height / 2;
        };
        return {
          width,
          height,
          above: top - bounds.top - bar.clientTop,
          below: bounds.bottom - bottom,
          offset: center(icon) - center(gear),
          iconSize: icon.getBoundingClientRect().width,
          gearSize: gear.getBoundingClientRect().width,
        };
      });

    await limits.waitFor();
    expect(await actions.textContent()).toBe("");
    expect(await actions.getByRole("button").count()).toBe(1);
    expect(await actions.locator("svg").count()).toBe(1);
    expect(await limits.locator('svg[aria-hidden="true"]').count()).toBe(1);
    const idle = await measure();
    expect(idle.width).toBe(idle.height);
    expect(idle.width).toBeGreaterThanOrEqual(36);
    expect(idle.above).toBeGreaterThanOrEqual(4);
    expect(idle.above).toBe(idle.below);
    expect(idle.offset).toBe(0);
    expect(idle.iconSize).toBe(idle.gearSize);
    await limits.hover();
    await tooltip.waitFor();
    expect(await tooltip.textContent()).toBe("Limits");
    expect(await measure()).toEqual(idle);
    await page.mouse.move(0, 0);
    await tooltip.waitFor({ state: "hidden" });
    await page.locator(".sidebar-grip").focus();
    await page.keyboard.press("Shift+Tab");
    await tooltip.waitFor();
    expect(await limits.evaluate((el) => el.matches(":focus-visible"))).toBe(
      true,
    );
    await page.keyboard.press("Enter");
    await popup.waitFor();
    await tooltip.waitFor({ state: "hidden" });
    expect(await limits.getAttribute("aria-expanded")).toBe("true");
    expect(
      await popup.evaluate((el) => el.contains(document.activeElement)),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
    expect(await limits.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await page.keyboard.press("Space");
    await popup.waitFor();
    await limits.click();
    await popup.waitFor({ state: "hidden" });
    await limits.click();
    await popup.waitFor();
    await page.getByRole("button", { name: "Search chats" }).click();
    await popup.waitFor({ state: "hidden" });
    expect(await limits.getAttribute("aria-expanded")).toBe("false");
    await limits.click();
    await popup.waitFor();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("disable-limits")),
    );
    await actions.waitFor({ state: "detached" });
    await popup.waitFor({ state: "detached" });
  } finally {
    await browser.close();
  }
}, 15000);

test("the sidebar meets the header and the terminal stays in the composer on either side of the mobile bar", async () => {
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
      expect(await limits.isVisible()).toBe(true);
      const trigger = page.locator("[data-chat-destination] [data-terminal]");
      expect(
        await trigger.evaluate((el) => {
          const row = el
            .closest("[data-chat-destination]")
            ?.getBoundingClientRect();
          const rect = el.getBoundingClientRect();
          return (
            !!row &&
            rect.top >= row.top &&
            rect.bottom <= row.bottom &&
            rect.right <= row.right &&
            el.contains(
              document.elementFromPoint(
                rect.x + rect.width / 2,
                rect.y + rect.height / 2,
              ),
            )
          );
        }),
      ).toBe(true);
    }
    // Touch dragging must follow the finger, not jump to the end of a slider.
    const side = page.locator(".workspace-sidebar");
    const box = await side.boundingBox();
    if (!box) throw Error("Missing sidebar");
    const session = await page.context().newCDPSession(page);
    const x = Math.round(box.x + box.width);
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y: 310 }],
    });
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x + 110, y: 310 }],
    });
    await session.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    expect(await side.evaluate((el) => el.getBoundingClientRect().width)).toBe(
      Math.round(box.width) + 110,
    );
  } finally {
    await browser.close();
  }
}, 15000);

test("resizing the chat sidebar preserves the draft, saved width and fold alignment", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 780 },
    });
    page.setDefaultTimeout(4000);
    await fixture(page);
    const grip = page.getByRole("separator", { name: "Ширина списка чатов" });
    const input = page.locator("[data-chat-composer] textarea");
    const width = () =>
      page
        .locator(".workspace-sidebar")
        .evaluate((el) => Math.round(el.getBoundingClientRect().width));
    await input.fill("Черновик");
    const initial = await width();
    const box = await grip.boundingBox();
    if (!box) throw Error("Missing sidebar grip");
    const x = box.x + box.width / 2;
    await page.mouse.move(x, 280);
    await page.mouse.down();
    await page.mouse.move(x + 100, 300, { steps: 4 });
    await page.waitForFunction(
      (expected) =>
        document
          .querySelector(".sidebar-grip")
          ?.getAttribute("aria-valuenow") === String(expected),
      initial + 100,
    );
    const saved = () =>
      page.evaluate(() => localStorage.getItem("inf.codes.chat-list.width"));
    expect(await saved()).toBeNull();
    expect(await width()).toBe(initial + 100);
    await page.mouse.up();
    expect(await saved()).toBe(String(initial + 100));
    expect(await width()).toBe(initial + 100);
    expect(await input.inputValue()).toBe("Черновик");
    const right = (selector: string) =>
      page.locator(selector).evaluate((el) => el.getBoundingClientRect().right);
    expect(await right(".workspace-navigation")).toBe(
      await right(".workspace-sidebar"),
    );
    await page.reload();
    await grip.waitFor();
    expect(await width()).toBe(initial + 100);
    await grip.press("ArrowRight");
    expect(await width()).toBe(initial + 116);
    await grip.press("End");
    expect(await width()).toBe(520);
    await page.getByRole("button", { name: "Открыть браузер" }).click();
    expect(await width()).toBeLessThan(520);
    expect(
      await page.locator("main").evaluate((el) => el.clientWidth),
    ).toBeGreaterThanOrEqual(330);
    await page.getByRole("button", { name: "Скрыть браузер" }).click();
    expect(await width()).toBe(520);
    await page.setViewportSize({ width: 780, height: 669 });
    await page.waitForFunction(
      () => (document.querySelector("main")?.clientWidth ?? 0) >= 360,
    );
    await page.setViewportSize({ width: 1200, height: 780 });
    await page.waitForFunction(
      () =>
        document.querySelector(".workspace-sidebar")?.getBoundingClientRect()
          .width === 520,
    );
    await page.evaluate(() =>
      window.__infReceive?.({
        type: "bar",
        placement: {
          edge: "right",
          inset: 84,
          offset: 12,
          width: 48,
          top: 120,
          bottom: 20,
          division: 410,
          gap: 16,
        },
      }),
    );
    await grip.waitFor({ state: "hidden" });
    expect(await width()).toBe(410);
    await page.evaluate(() =>
      window.__infReceive?.({ type: "bar", placement: { edge: "none" } }),
    );
    await grip.waitFor();
    expect(await width()).toBe(520);
    await grip.dblclick();
    expect(await width()).toBe(initial);
    expect(await saved()).toBeNull();
    // A transient drag must not leave the sidebar width on the workbench
    // after a compact layout replaces it with a drawer.
    await page.mouse.move(x, 280);
    await page.mouse.down();
    await page.mouse.move(x + 36, 280);
    await page.setViewportSize({ width: 390, height: 760 });
    await page.locator(".sidebar-grip").waitFor({ state: "detached" });
    await page.mouse.up();
    expect(
      await page
        .locator(".workbench")
        .evaluate((el) => (el as HTMLElement).style.getPropertyValue("--list")),
    ).toBe("");
    await page.setViewportSize({ width: 1200, height: 780 });
    await grip.waitFor();
    expect(await width()).toBe(initial);
  } finally {
    await browser.close();
  }
}, 15000);

test("limits preload before opening the drawer, isolate servers and respect plugin disablement; provider settings expose ENV only", async () => {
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
    const mac = "mac/codex,mac/claude";
    const pc = "pc/codex,pc/claude";
    await page.waitForFunction(
      (expected) => document.body.dataset.usage === expected,
      mac,
    );
    await page.locator(".workspace-navigation button").first().tap();
    const target = await button("Лимиты").boundingBox();
    expect(target?.height).toBe(44);
    expect(target?.width).toBe(44);
    await button("Лимиты").tap();
    const popup = page.locator('[data-slot="popover-content"]');
    await popup.getByText("Загружаем…").waitFor();
    await popup.getByText("mac/claude").waitFor();
    expect(await popup.getByRole("combobox").count()).toBe(1);
    expect(await calls()).toBe(mac);
    await popup.getByRole("combobox", { name: "Сервер" }).tap();
    await page.getByRole("option", { name: /pc/i }).tap();
    await popup.getByText("pc/codex").waitFor();
    await popup.getByText("pc/claude").waitFor();
    await signal("late-reply");
    expect(await button("Обновить лимиты").count()).toBe(1);
    await button("Обновить лимиты").tap();
    const expected = [mac, pc, pc].join(",");
    await page.waitForFunction(
      (value) => document.body.dataset.usage === value,
      expected,
    );
    expect(await popup.innerText()).not.toContain("private@example.test");
    expect(await popup.innerText()).not.toContain("mac/codex");
    expect(await popup.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "detached" });
    await button("Лимиты").tap();
    await popup.getByText("mac/codex").waitFor();
    await popup.getByText("mac/claude").waitFor();
    expect(await calls()).toBe(expected);
    // The group owns the entire sidebar, including its open popovers.
    await signal("switch-group");
    await popup.waitFor({ state: "detached" });
    await button("Лимиты").tap();
    await popup.getByText("next/mac/codex").waitFor();
    expect(await popup.getByText("mac/claude", { exact: true }).count()).toBe(
      0,
    );
    await signal("switch-group");
    await popup.waitFor({ state: "detached" });
    await button("Лимиты").tap();
    await popup.getByText("mac/codex", { exact: true }).waitFor();
    const afterSwitch = [expected, mac, mac].join(",");
    expect(await calls()).toBe(afterSwitch);
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "detached" });
    await signal("disable-limits");
    await button("Лимиты").waitFor({ state: "detached" });
    expect(await page.locator("[data-chat-list-actions]").count()).toBe(0);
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
    expect(await calls()).toBe(afterSwitch);
  } finally {
    await browser.close();
  }
}, 20000);
