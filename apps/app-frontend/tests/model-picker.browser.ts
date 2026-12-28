import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Action, Json, NetworkView } from "@inf.codes/plugin-sdk";
import { official } from "@inf.codes/plugins";
import { chromium, type Locator, type Page } from "playwright-core";
import list from "../../../plugins/chat-list/locales/ru.json";
import ru from "../../../plugins/chat-title-generation/locales/ru.json";

test("the model picker stays in the chat when the vertical bar moves", async () => {
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "picker")
    .replace(localeMarker, "ru");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 951, height: 669 },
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
      const agent = {
        id: "codex",
        name: "Codex",
        kind: "codex",
        enabled: true,
        available: true,
      };
      const model = {
        id: "example",
        name: "Example Model",
        default: true,
        efforts: ["low", "high"],
        serviceTiers: ["default", "fast"],
      };
      const models = [
        model,
        ...Array.from({ length: 240 }, (_, index) => ({
          ...model,
          id: `test-${index}`,
          name: `Test ${index}`,
          default: false,
        })),
      ];
      let delayRefresh = false;
      window.addEventListener("delay-refresh", () => {
        delayRefresh = true;
      });
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage = JSON.parse(raw);
          if (message.type === "ready") {
            const plugins = {
              chats: [],
              providers: { items: [agent], turns: {} },
            };
            const mac = { online: true, snapshot: { revision: 1, plugins } };
            window.__infReceive?.({
              type: "view",
              view: { local: null, nodes: { mac } },
            });
          } else if (message.type === "dispatch") {
            const reply = () =>
              window.__infReceive?.({
                type: "response",
                id: message.id,
                result: {
                  Ok: message.action.action === "models" ? models : [],
                },
              });
            if (message.action.action === "models" && delayRefresh) {
              delayRefresh = false;
              window.addEventListener("models-ready", reply, { once: true });
            } else reply();
          }
        },
      };
    });
    await page.goto(appOrigin);
    const bar = (edge: "left" | "right", inset: number, division?: number) =>
      page.evaluate(
        (placement) => window.__infReceive?.({ type: "bar", placement }),
        {
          edge,
          inset,
          division,
          offset: 12,
          width: 48,
          top: 120,
          bottom: 20,
        },
      );
    await bar("right", 84);
    const button = page.getByRole("button", { name: /^Выбрать модель/ });
    await button.tap();
    const picker = page.locator('[data-slot="popover-content"]');
    await picker.getByText("Example Model").waitFor();
    const check = async () =>
      page.waitForFunction(
        (trigger) => {
          const bounds = trigger.closest("main")?.getBoundingClientRect();
          const menu = document
            .querySelector('[data-slot="popover-content"]')
            ?.getBoundingClientRect();
          if (!bounds || !menu) return false;
          const anchor = trigger.getBoundingClientRect();
          const center = anchor.left + anchor.width / 2;
          return (
            menu.left >= bounds.left &&
            menu.right <= bounds.right &&
            menu.left < center &&
            center < menu.right &&
            menu.top >= bounds.top &&
            Math.abs(anchor.top - menu.bottom - 10) < 1
          );
        },
        await button.elementHandle(),
      );
    await check();
    await bar("left", 76);
    await check();
    await bar("right", 84, 480);
    await check();
    await bar("right", 104, 480);
    await check();
    const refresh = picker.getByRole("button", {
      name: "Обновить список моделей",
    });
    await page.evaluate(() => window.dispatchEvent(new Event("delay-refresh")));
    await refresh.tap();
    expect(await refresh.isDisabled()).toBe(true);
    expect(await picker.getByText("Example Model").isVisible()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("models-ready")));
    await picker
      .locator('button[title="Обновить список моделей"]:enabled')
      .waitFor();
    const search = picker.getByRole("searchbox");
    const active = () =>
      page.evaluate(() => (document.activeElement as HTMLElement)?.title);
    const viewport = picker.locator(
      "[data-menu-highlights]:has([data-model-position])",
    );
    const mounted = viewport.locator("[data-menu-option]");
    const visibleFocus = () =>
      viewport.evaluate((list) => {
        const row = document.activeElement?.getBoundingClientRect();
        const bounds = list.getBoundingClientRect();
        return (
          !!row && row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1
        );
      });
    expect(await mounted.count()).toBeLessThan(60);
    await search.press("ArrowDown");
    expect(await active()).toBe("Example Model");
    await viewport.evaluate((list) => {
      list.scrollTop = list.scrollHeight;
    });
    await picker.getByText("Test 239", { exact: true }).waitFor();
    expect(await active()).toBe("Example Model");
    expect(await mounted.count()).toBeLessThan(60);
    await page.keyboard.press("Tab");
    expect(await active()).toBe("Test 0");
    expect(await visibleFocus()).toBe(true);
    await page.keyboard.press("Shift+Tab");
    expect(await active()).toBe("Example Model");
    await page.keyboard.press("End");
    expect(await active()).toBe("Test 239");
    expect(await visibleFocus()).toBe(true);
    expect(
      await viewport.locator("li:focus-within").getAttribute("aria-posinset"),
    ).toBe("241");
    expect(
      await viewport.locator("li:focus-within").getAttribute("aria-setsize"),
    ).toBe("241");
    await page.keyboard.press("ArrowDown");
    expect(await active()).toBe("Example Model");
    await page.keyboard.press("ArrowUp");
    expect(await active()).toBe("Test 239");
    await page.keyboard.press("Home");
    expect(await active()).toBe("Example Model");
    await picker.getByText("Example Model").tap();
    await picker.waitFor({ state: "hidden" });
    expect(await button.getAttribute("aria-label")).toContain("Example Model");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 480, height: 750 });
    await button.tap();
    const sheet = page.locator('[data-slot="sheet-content"]');
    await sheet.getByText("Example Model").waitFor();
    expect(await sheet.evaluate((el) => el.getBoundingClientRect().right)).toBe(
      480 - 104,
    );
    await bar("left", 76);
    expect(await sheet.evaluate((el) => el.getBoundingClientRect().left)).toBe(
      76,
    );
    await page.evaluate(() =>
      window.__infReceive?.({ type: "bar", placement: { edge: "none" } }),
    );
    expect(await sheet.evaluate((el) => el.getBoundingClientRect().width)).toBe(
      480,
    );
    const filter = sheet.getByRole("searchbox");
    await filter.press("ArrowUp");
    expect(await active()).toBe("Test 239");
    await filter.fill("codex 238");
    await filter.press("Home");
    expect(await filter.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await filter.evaluate((el) =>
      (el as HTMLInputElement).setSelectionRange(3, 3),
    );
    await filter.press("ArrowLeft");
    expect(
      await filter.evaluate((el) => (el as HTMLInputElement).selectionStart),
    ).toBe(2);
    await filter.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    expect(await sheet.isVisible()).toBe(true);
    await filter.press("Enter");
    await sheet.waitFor({ state: "hidden" });
    expect(await button.getAttribute("aria-label")).toContain("Test 238");
  } finally {
    await browser.close();
  }
}, 20000);

const desktop = join(import.meta.dir, "../dist");

async function titleSettings(page: Page, mobile: boolean) {
  const origin = mobile ? appOrigin : "https://tauri.localhost/";
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "titles")
    .replace(localeMarker, "ru");
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(origin).origin) return route.abort();
    if (mobile) return route.fulfill({ contentType: "text/html", body: html });
    return route.fulfill({
      path: join(desktop, url.pathname === "/" ? "index.html" : url.pathname),
    });
  });
  const plugin = "chat-title-generation";
  const entries = official.filter(({ manifest }) =>
    [plugin, "chat-list"].includes(manifest.id),
  );
  await page.addInitScript(
    ({ mobile, plugin, entries }) => {
      let push: (view: NetworkView) => void;
      let revision = 0;
      let home = true;
      let remote = false;
      let disabled = "";
      let bridge = true;
      let group = "a";
      let large = false;
      let hold = "";
      let release: (() => void) | undefined;
      const agent = { enabled: true, available: true, permissionModes: [] };
      const node = (id: string, name: string, online: boolean) => ({
        online,
        snapshot: {
          revision,
          plugins: {
            devices: { computer: { name, icon: "laptop" } },
            settings:
              mobile && id === "home"
                ? { themes: {} }
                : { scope: group.repeat(64), themes: {} },
            chats: [],
            providers: {
              items: [
                { ...agent, id: "codex", name: "Codex", kind: "codex", bridge },
                {
                  ...agent,
                  id: "claude-code",
                  name: "Claude Code",
                  kind: "claude",
                  bridge,
                },
                {
                  ...agent,
                  id: "custom",
                  name: "Other",
                  kind: "codex",
                  bridge: true,
                },
              ],
              turns: {},
            },
            plugins: Object.fromEntries(
              entries.map((entry) => [
                entry.manifest.id,
                {
                  ...entry,
                  revision,
                  writer: "home",
                  status:
                    disabled === entry.manifest.id ? "disabled" : "enabled",
                },
              ]),
            ) as unknown as Json,
            [plugin]: JSON.parse(
              sessionStorage.getItem(`${group}/${id}`) ?? "null",
            ) ?? {
              revision: 0,
              enabled: false,
              provider: null,
              model: null,
            },
          },
        },
      });
      function publish() {
        revision++;
        push({
          local: mobile ? null : "home",
          nodes: {
            home: node("home", "Mac", home),
            work: node("work", "Office", remote),
          },
        });
      }
      window.addEventListener("fixture", (event) => {
        const mode = (event as CustomEvent<string>).detail;
        if (mode === "connect") remote = !remote;
        else if (mode === "home") home = !home;
        else if (mode === "bridge") bridge = !bridge;
        else if (mode === "large") large = true;
        else if (mode === "a" || mode === "b") group = mode;
        else if (mode.startsWith("hold-")) {
          hold = mode.slice(5);
          return;
        } else if (mode === "release") {
          release?.();
          return;
        } else disabled = mode;
        publish();
      });
      async function dispatch(target: string, action: Action): Promise<Json> {
        const result = respond(target, action);
        if (action.plugin === plugin && action.action === hold) {
          hold = "";
          sessionStorage.setItem("pending", action.action);
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return result;
      }
      function respond(target: string, action: Action): Json {
        if (action.plugin !== plugin) return null;
        const payload = action.payload as Record<string, Json>;
        if (action.action === "update") {
          const saved = { ...payload, revision: Number(payload.revision) + 1 };
          sessionStorage.setItem(`${group}/${target}`, JSON.stringify(saved));
          publish();
          return saved;
        }
        if (action.action !== "models") throw new Error("Unexpected action");
        const calls: string[] = JSON.parse(
          sessionStorage.getItem("calls") ?? "[]",
        );
        calls.push(`${target}/${payload.provider}`);
        sessionStorage.setItem("calls", JSON.stringify(calls));
        if (group === "b") return [{ id: "b-only", name: "Only B" }];
        if (large)
          return Array.from({ length: 100 }, (_, i) => ({
            id: `model-${i}`,
            name:
              i === 99
                ? "Zulu"
                : i === 98
                  ? "Quartz"
                  : i === 97
                    ? "Aqua"
                    : `Atlas ${i}`,
          }));
        if (payload.provider === "claude-code") {
          if (calls.length === 2) return { error: "auth_required" };
          return [{ id: "claude-test", name: "Claude Demo" }];
        }
        return [
          { id: `${target}-small`, name: "Small" },
          { id: `${target}-large`, name: "Large" },
        ];
      }
      if (mobile) {
        window.ReactNativeWebView = {
          async postMessage(raw) {
            const message: PageMessage = JSON.parse(raw);
            if (message.type === "ready") {
              push = (view) => window.__infReceive?.({ type: "view", view });
              publish();
            } else if (message.type === "dispatch") {
              const Ok = await dispatch(message.target, message.action);
              window.__infReceive?.({
                type: "response",
                id: message.id,
                result: { Ok },
              });
            }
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
              },
            ) {
              if (command === "subscribe") {
                push = (state) => args.onUpdate.onmessage(state);
                publish();
              }
              if (command === "dispatch")
                return dispatch(args.target, args.action);
              return null;
            },
          },
        });
      }
    },
    { mobile, plugin, entries },
  );
  await page.goto(`${origin}#/settings/chats/chats`);
}

for (const mobile of [false, true]) {
  test.skipIf(!mobile && !existsSync(join(desktop, "index.html")))(
    `chat title models stay on the selected computer with ${mobile ? "touch" : "the keyboard"}`,
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      try {
        const page = await browser.newPage({
          viewport: mobile
            ? { width: 320, height: 640 }
            : { width: 1152, height: 760 },
          isMobile: mobile,
          hasTouch: mobile,
          locale: "ru",
          reducedMotion: "reduce",
        });
        page.setDefaultTimeout(4000);
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await titleSettings(page, mobile);
        const toggle = page.getByRole("switch", { name: ru.title });
        const field = (name: string) =>
          page.getByRole("combobox", { name, exact: true });
        const computer = field(ru.computer);
        const provider = field(ru.provider);
        const model = field(ru.model);
        const act = (control: Locator, key = "Enter") =>
          mobile ? control.tap() : control.press(key);
        const simulate = (detail: string) =>
          page.evaluate(
            (detail) =>
              window.dispatchEvent(new CustomEvent("fixture", { detail })),
            detail,
          );
        const calls = () =>
          page.evaluate(() =>
            JSON.parse(sessionStorage.getItem("calls") ?? "[]"),
          );
        async function choose(control: Locator, name: RegExp, key = "Home") {
          await act(control);
          const option = page.getByRole("option", { name });
          await option.waitFor();
          expect(
            await option.evaluate((el) => {
              const rect = el.getBoundingClientRect();
              return (
                rect.left >= 0 && rect.right <= innerWidth && rect.width > 0
              );
            }),
          ).toBe(true);
          if (mobile) await option.tap();
          else {
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press(key);
            await option.and(page.locator(":focus")).waitFor();
            await page.keyboard.press("Enter");
          }
          await option.waitFor({ state: "hidden" });
        }
        await page.getByText(ru.description).waitFor();
        expect(await toggle.isChecked()).toBe(false);
        expect(await provider.count()).toBe(0);
        await simulate("bridge");
        await page.getByText(ru.noBridge).waitFor();
        expect(await toggle.isDisabled()).toBe(true);
        await simulate("bridge");
        await act(toggle, "Space");
        await provider.waitFor();
        expect(await model.isDisabled()).toBe(true);
        await choose(provider, /^Codex$/);
        expect(await model.isEnabled()).toBe(true);
        expect(await calls()).toEqual([]);
        await choose(model, /Large/, "End");
        await model.getByText("home-large").waitFor();
        await choose(provider, /Claude/, "End");
        await page.getByText(ru.claudeHint).waitFor();
        expect(await model.textContent()).toContain(ru.chooseModel);
        await act(model);
        await page
          .getByRole("status")
          .filter({ hasText: ru.claudeAuth })
          .waitFor();
        expect(await page.getByRole("option").count()).toBe(0);
        await act(page.getByRole("button", { name: ru.refresh }));
        await choose(model, /Claude Demo/);
        await model.getByText("claude-test").waitFor();
        await page.reload();
        await model.getByText("claude-test").waitFor();
        await simulate("connect");
        await simulate("home");
        await page.getByText(ru.offlineHint).waitFor();
        expect(await computer.textContent()).toContain("Mac");
        expect(await model.isDisabled()).toBe(true);
        await simulate("home");
        await simulate("connect");
        await page.getByText(ru.offlineHint).waitFor({ state: "hidden" });
        await choose(computer, /Office/, "End");
        await page.getByText(ru.offlineHint).waitFor();
        expect(await toggle.isDisabled()).toBe(true);
        await simulate("connect");
        await page.getByText(ru.offlineHint).waitFor({ state: "hidden" });
        expect(await toggle.isChecked()).toBe(false);
        await act(toggle, "Space");
        await choose(provider, /^Codex$/);
        await choose(model, /Small/);
        await model.getByText("work-small").waitFor();
        await act(toggle, "Space");
        await model.waitFor({ state: "hidden" });
        await simulate("connect");
        await page.getByText(ru.offlineHint).waitFor();
        await simulate("connect");
        await page.getByText(ru.offlineHint).waitFor({ state: "hidden" });
        await act(toggle, "Space");
        await model.getByText("work-small").waitFor();
        await choose(computer, /^Mac$/);
        await model.getByText("claude-test").waitFor();
        const confirm = page.getByText(list.confirmDelete);
        await simulate("chat-title-generation");
        await toggle.waitFor({ state: "hidden" });
        await confirm.waitFor();
        await simulate("chat-list");
        await confirm.waitFor({ state: "hidden" });
        await model.getByText("claude-test").waitFor();
        expect(await calls()).toEqual([
          "home/codex",
          "home/claude-code",
          "home/claude-code",
          "work/codex",
        ]);
        // A second group can have an online node with the same ID and a
        // lower settings revision. Neither late response belongs to it.
        await page.evaluate(() =>
          sessionStorage.setItem(
            "b/home",
            JSON.stringify({
              revision: 1,
              enabled: true,
              provider: "codex",
              model: "b-current",
            }),
          ),
        );
        async function switchWhilePending(action: string) {
          await page.waitForFunction(
            (action) => sessionStorage.getItem("pending") === action,
            action,
          );
          await simulate("b");
          await simulate("release");
        }
        await choose(provider, /^Codex$/);
        await simulate("hold-models");
        await act(model);
        await switchWhilePending("models");
        await model.getByText("b-current").waitFor();
        expect(await page.getByRole("option").count()).toBe(0);
        await choose(model, /Only B/);
        await model.getByText("b-only").waitFor();
        await simulate("a");
        await model.getByText(ru.chooseModel).waitFor();
        await simulate("hold-update");
        await choose(model, /Small/);
        await switchWhilePending("update");
        await model.getByText("b-only").waitFor();
        await act(toggle, "Space");
        await model.waitFor({ state: "hidden" });
        expect(
          await page.evaluate(() =>
            JSON.parse(sessionStorage.getItem("b/home") ?? "null"),
          ),
        ).toEqual({
          revision: 3,
          enabled: false,
          provider: "codex",
          model: "b-only",
        });
        await simulate("a");
        await model.getByText("home-small").waitFor();
        const previous = await calls();
        await simulate("large");
        expect(await calls()).toEqual(previous);
        // Discovery may finish after the user has left the trigger.
        await simulate("hold-models");
        await model.press("Enter");
        await model.and(page.locator('[aria-busy="true"]')).waitFor();
        await provider.focus();
        await simulate("release");
        await model.and(page.locator('[aria-busy="false"]')).waitFor();
        expect(await model.getAttribute("aria-expanded")).toBe("false");
        expect(
          await provider.evaluate((el) => el === document.activeElement),
        ).toBe(true);
        await act(model);
        const rows = page.locator(
          '[data-slot="select-item"][aria-setsize="100"]',
        );
        await rows.first().waitFor();
        expect(await rows.count()).toBeLessThan(40);
        await page
          .locator('[data-slot="select-content"]:focus-within')
          .waitFor();
        await page.keyboard.press("End");
        const last = rows.filter({ hasText: "Zulu" });
        await last.and(page.locator(":focus")).waitFor();
        expect(await last.innerText()).toContain("model-99");
        expect(await last.getAttribute("aria-posinset")).toBe("100");
        await page.keyboard.press("Escape");
        await model.and(page.locator(":focus")).waitFor();
        await model.getByText("home-small").waitFor();
        if (mobile) {
          await model.tap();
          await page
            .locator('[data-slot="select-content"]:focus-within')
            .waitFor();
          await page.keyboard.press("End");
          await last.tap();
        } else {
          // Search survives snapshots, but leaving the trigger starts a new prefix.
          await model.press("a");
          await model.getByText("model-0", { exact: true }).waitFor();
          await simulate("a");
          await model.press("q");
          await model.getByText("model-97", { exact: true }).waitFor();
          await provider.focus();
          await model.press("z");
        }
        await model.getByText("model-99").waitFor();
        expect(await calls()).toEqual([...previous, "home/codex"]);
        await act(model);
        await last.waitFor();
        await simulate("b");
        await rows.first().waitFor({ state: "hidden" });
        expect(await page.getByText("model-99").count()).toBe(0);
        expect(
          await page
            .getByRole("main")
            .evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    30000,
  );
}
