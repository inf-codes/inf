import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium } from "playwright-core";
import { revealChatActions } from "./fixtures/toolbar";

test("the mobile panel opens an authorized native session without remote input or changes to chat", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1366, height: 840 },
      hasTouch: true,
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(5000);
    const html: string = require("../dist-mobile/page.js");
    await page.route("**/*", (route) =>
      route.request().url() === appOrigin
        ? route.fulfill({
            contentType: "text/html",
            body: html
              .replace(channelMarker, "web")
              .replace(localeMarker, "en"),
          })
        : route.abort(),
    );
    await page.addInitScript(() => {
      let online = true,
        shared = true,
        revision = 0;
      const writes: unknown[] = [];
      const publish = () => {
        revision++;
        const machine = (browser: Json, connected = true) => ({
          online: connected,
          snapshot: { revision, plugins: { browser, chats: [], projects: [] } },
        });
        const share = shared
          ? { id: "a".repeat(32), url: "http://localhost:3000/" }
          : null;
        window.__infReceive?.({
          type: "view",
          view: {
            local: null,
            nodes: {
              mac: machine({ proxyVersion: 1, share }, online),
              other: machine({ proxyVersion: 1, share: null }),
              older: machine({ id: "tab-a", controller: null }),
            },
          },
        });
      };
      window.addEventListener("network-change", () => {
        online = !online;
        publish();
      });
      window.addEventListener("revoke", () => {
        shared = false;
        publish();
      });
      window.ReactNativeWebView = {
        postMessage(raw) {
          const msg: PageMessage = JSON.parse(raw);
          if (msg.type === "ready") return publish();
          if (msg.type !== "dispatch") return;
          const { target, action } = msg;
          if (action.plugin === "browser") {
            writes.push({ target, action });
            document.body.dataset.writes = JSON.stringify(writes);
          }
          window.__infReceive?.({
            type: "response",
            id: msg.id,
            result: { Ok: null },
          });
        },
      };
    });
    await page.goto(appOrigin);
    const btn = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const draft = page.locator("[data-chat-composer] textarea");
    await draft.fill("Keep me");
    await revealChatActions(page);
    await btn("Open browser").click();
    const panel = page.locator("[data-browser]");
    const main = page.locator("main").first();
    const open = btn("Open on phone");
    await open.waitFor();
    const width = await panel.evaluate((el) => el.clientWidth);
    await page.getByLabel("Browser width").press("ArrowRight");
    expect(await panel.evaluate((el) => el.clientWidth)).toBeLessThan(width);
    await btn("Expand browser").tap();
    expect(await main.isVisible()).toBe(false);
    await btn("Restore browser panel").tap();
    expect(await main.isVisible()).toBe(true);
    await page.setViewportSize({ width: 790, height: 740 });
    await page.waitForFunction(
      () => (document.querySelector("main")?.clientWidth ?? 0) >= 320,
    );
    expect(await panel.evaluate((el) => el.clientWidth)).toBeGreaterThan(310);
    await page.setViewportSize({ width: 390, height: 778 });
    expect(await main.isVisible()).toBe(false);
    expect(await panel.locator("iframe,canvas").count()).toBe(0);
    expect(await panel.getByLabel("Localhost address").isVisible()).toBe(true);
    expect(await btn("Go").isDisabled()).toBe(true);
    expect(await page.locator("body").getAttribute("data-writes")).toBeNull();
    await open.tap();
    await btn("Collapse browser panel").tap();
    expect(await draft.inputValue()).toBe("Keep me");
    await revealChatActions(page);
    await btn("Open browser").tap();
    await open.waitFor();
    const toggle = () =>
      page.evaluate(() => window.dispatchEvent(new Event("network-change")));
    await toggle();
    await panel.getByText("Computer offline", { exact: true }).waitFor();
    expect(await open.count()).toBe(0);
    await toggle();
    await open.waitFor();
    const machine = panel.getByRole("combobox");
    await machine.selectOption("older");
    await panel.getByText("Update inf.codes on the computer").waitFor();
    expect(await open.count()).toBe(0);
    await machine.selectOption("other");
    await panel
      .getByText('You can still use "Send to phone"', { exact: false })
      .waitFor();
    await machine.selectOption("mac");
    await open.waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("revoke")));
    await panel.getByText("Update inf.codes on the computer").waitFor();
    expect(await open.count()).toBe(0);
    expect(
      JSON.parse(
        (await page.locator("body").getAttribute("data-writes")) ?? "null",
      ),
    ).toEqual([
      {
        target: "mac",
        action: {
          plugin: "browser",
          action: "preview",
          payload: "a".repeat(32),
        },
      },
    ]);
    await btn("Collapse browser panel").tap();
    expect(await draft.inputValue()).toBe("Keep me");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);

test("trusted mobile address and chat actions use the displayed owner, preserve drafts and cancel stale opens", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(5000);
    const html: string = require("../dist-mobile/page.js");
    await page.route("**/*", (route) =>
      route.request().url() === appOrigin
        ? route.fulfill({
            contentType: "text/html",
            body: html
              .replace(channelMarker, "web")
              .replace(localeMarker, "en"),
          })
        : route.abort(),
    );
    await page.addInitScript(() => {
      const answer = [
        "http://localhost:3000/orders?x=1#item",
        "[Details](http://127.0.0.1:8080/a)",
        "Готово, открой localhost:3000/orders?x=1#item.\n(127.0.0.1:3000).",
        "`localhost:9010/` api.localhost:9900/ localhost:9001.example",
        "```txt\nlocalhost:3020/plain\n```",
        "[Short IP](http://127.1:8080/)",
        "[Docs](https://example.test/guide)",
      ].join("\n\n");
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (value: string) => {
            document.body.dataset.original = String(value === answer);
          },
        },
      });
      let online = true;
      let reversed = false;
      let group = "a",
        revision = 0;
      const writes: unknown[] = [];
      const now = Date.now();
      const publish = () => {
        revision++;
        const machine = (id: string, char: string) => ({
          online: id === "mac" || online,
          snapshot: {
            revision,
            plugins: {
              browser: {
                proxyVersion: 1,
                open: `open:${char.repeat(32)}`,
                share: null,
              },
              node: { id },
              settings: { scope: group.repeat(64) },
              plugins: {
                browser: {
                  status: "enabled",
                  digest: null,
                  revision: 1,
                  writer: id,
                },
              },
              chats:
                id === "mac"
                  ? [
                      {
                        id: "orders",
                        title: "Orders",
                        updatedAt: now,
                        messageCount: 1,
                      },
                    ]
                  : [],
              projects: [],
            },
          },
        });
        window.__infReceive?.({
          type: "view",
          view: {
            local: null,
            phoneId: "phone",
            nodes: reversed
              ? { studio: machine("studio", "d"), mac: machine("mac", "c") }
              : { mac: machine("mac", "c"), studio: machine("studio", "d") },
          },
        });
      };
      window.addEventListener("toggle-studio", () => {
        online = !online;
        publish();
      });
      window.addEventListener("reorder", () => {
        reversed = !reversed;
        publish();
      });
      window.addEventListener("change-group", () => {
        group = "b";
        publish();
      });
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage = JSON.parse(raw);
          if (message.type === "ready") return publish();
          if (
            message.type === "openLocalSite" ||
            message.type === "cancelLocalSite"
          ) {
            writes.push(
              message.type === "openLocalSite"
                ? [message.target, message.url, message.offer.writer]
                : ["cancel"],
            );
            document.body.dataset.writes = JSON.stringify(writes);
            if (message.type === "openLocalSite") {
              const reply = () =>
                window.__infReceive?.({
                  type: "response",
                  id: message.id,
                  result: { Ok: null },
                });
              if (message.url.includes("pending"))
                window.addEventListener("finish", reply, { once: true });
              else reply();
            }
            return;
          }
          if (message.type !== "dispatch") return;
          const { id, action } = message;
          if (action.plugin === "browser")
            throw Error("Unexpected general browser action");
          const Ok =
            action.action === "messages"
              ? {
                  hasMore: false,
                  messages: [
                    {
                      id: 1,
                      role: "assistant",
                      createdAt: now,
                      text: answer,
                    },
                  ],
                }
              : null;
          window.__infReceive?.({ type: "response", id, result: { Ok } });
        },
      };
    });
    await page.goto(appOrigin);
    const btn = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const writes = () =>
      page.evaluate(() => JSON.parse(document.body.dataset.writes ?? "[]"));
    const composer = page.locator("[data-chat-composer]");
    const draft = composer.locator("textarea");
    await composer.getByRole("combobox", { name: /^Computer/ }).tap();
    await page.getByRole("option", { name: "studio", exact: true }).tap();
    await draft.fill("Keep the new draft");
    await revealChatActions(page);
    await btn("Open browser").tap();
    const panel = page.locator("[data-browser]");
    const machine = panel.getByRole("combobox");
    const address = panel.getByLabel("Localhost address");
    const go = btn("Go");
    expect(await machine.inputValue()).toBe("studio");
    for (const [width, height] of [
      [320, 568],
      [320, 232],
      [390, 844],
      [562, 232],
    ]) {
      if (width === 562) {
        await page.evaluate(() =>
          window.__infReceive?.({
            type: "bar",
            placement: {
              edge: "right",
              inset: 62,
              offset: 6,
              width: 50,
              top: 52,
              bottom: 10,
            },
          }),
        );
      }
      await page.setViewportSize({ width, height });
      await address.focus();
      const box = await address.boundingBox();
      const button = await go.boundingBox();
      expect(
        box &&
          button &&
          box.x >= 0 &&
          box.width > 110 &&
          box.y > 0 &&
          box.y + box.height <= height &&
          button.x + button.width <= width - (width === 562 ? 62 : 0),
      ).toBe(true);
      expect(
        await address.evaluate((el) =>
          Number.parseInt(getComputedStyle(el).fontSize, 10),
        ),
      ).toBeGreaterThanOrEqual(16);
      if (height === 232) {
        const visible = async (role: "alert" | "status") => {
          const message = panel.getByRole(role);
          await message.waitFor();
          expect(
            await message.evaluate((el) => {
              const rect = el.getBoundingClientRect();
              const parent = el
                .closest("[data-browser]")
                ?.getBoundingClientRect();
              return (
                !!parent &&
                rect.bottom <= parent.bottom &&
                rect.bottom <= innerHeight &&
                rect.top >=
                  (document
                    .querySelector("[data-browser] form")
                    ?.getBoundingClientRect().bottom ?? Infinity)
              );
            }),
          ).toBe(true);
        };
        await address.fill("https://example.test/");
        await address.press("Enter");
        await visible("alert");
        const toggle = () =>
          page.evaluate(() => window.dispatchEvent(new Event("toggle-studio")));
        await toggle();
        await visible("status");
        expect(await go.isDisabled()).toBe(true);
        expect(await machine.inputValue()).toBe("studio");
        await toggle();
      }
    }
    expect(await writes()).toEqual([]);
    await address.fill("localhost:3000/orders?x=1#item");
    await go.evaluate((el) => (el as HTMLElement).click());
    await address.evaluate((el) => el.closest("form")?.requestSubmit());
    expect(await writes()).toEqual([]);
    await go.tap();
    expect(await writes()).toEqual([
      ["studio", "http://localhost:3000/orders?x=1#item", "studio"],
    ]);
    await address.fill("3000");
    await machine.selectOption("mac");
    expect(await address.inputValue()).toBe("3000");
    await address.press("Enter");
    expect((await writes()).at(-1)).toEqual([
      "mac",
      "http://localhost:3000/",
      "mac",
    ]);
    await address.fill("127.0.0.1:8080/pending");
    await go.tap();
    await address.press("Enter");
    expect(await writes()).toHaveLength(3);
    await page.evaluate(() => window.dispatchEvent(new Event("reorder")));
    await panel.locator("select option:first-child[value=studio]").waitFor({
      state: "attached",
    });
    expect(await machine.inputValue()).toBe("mac");
    expect(await address.inputValue()).toBe("127.0.0.1:8080/pending");
    expect(await writes()).toHaveLength(3);
    await machine.selectOption("studio");
    expect((await writes()).at(-1)).toEqual(["cancel"]);
    await page.evaluate(() => window.dispatchEvent(new Event("finish")));
    await page.evaluate(() =>
      window.__infReceive?.({ type: "bar", placement: { edge: "none" } }),
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await btn("Collapse browser panel").tap();
    expect(await draft.inputValue()).toBe("Keep the new draft");
    await btn("Show sidebar").tap();
    await page.getByText("Orders", { exact: true }).tap();
    const links = page.locator(".chat-history a");
    await links.first().waitFor();
    expect(await links.count()).toBe(6);
    await draft.fill("Keep the chat draft");
    await revealChatActions(page);
    await btn("Open browser").tap();
    await machine.selectOption("studio");
    await btn("Collapse browser panel").tap();
    await btn("Copy response").tap();
    expect(await page.locator("body").getAttribute("data-original")).toBe(
      "true",
    );
    expect(await links.first().innerText()).toContain("From mac");
    expect(await links.nth(1).innerText()).toContain("From mac");
    expect(await links.nth(4).innerText()).toBe("Short IP");
    expect(await links.last().innerText()).toBe("Docs");
    expect(await writes()).toHaveLength(4);
    await links.first().evaluate((el) => (el as HTMLElement).click());
    expect(await writes()).toHaveLength(4);
    await links.first().tap();
    expect((await writes()).at(-1)).toEqual([
      "mac",
      "http://localhost:3000/orders?x=1#item",
      "mac",
    ]);
    expect(await links.nth(1).innerText()).toContain("http://127.0.0.1:8080/a");
    await links.nth(1).tap();
    expect((await writes()).at(-1)).toEqual([
      "mac",
      "http://127.0.0.1:8080/a",
      "mac",
    ]);
    expect(await links.nth(2).innerText()).toContain(
      "localhost:3000/orders?x=1#item",
    );
    await links.nth(2).tap();
    await links.nth(3).tap();
    expect((await writes()).slice(-2)).toEqual([
      ["mac", "http://localhost:3000/orders?x=1#item", "mac"],
      ["mac", "http://127.0.0.1:3000/", "mac"],
    ]);
    expect(await links.last().getAttribute("href")).toBe(
      "https://example.test/guide",
    );
    expect(await links.last().getAttribute("target")).toBe("_blank");
    expect(await draft.inputValue()).toBe("Keep the chat draft");
    const previous = await links.first().elementHandle();
    await revealChatActions(page);
    await btn("Open browser").tap();
    expect(await machine.inputValue()).toBe("studio");
    await address.fill("localhost:3100/pending");
    await go.tap();
    await page.evaluate(() => window.dispatchEvent(new Event("change-group")));
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLInputElement>(
          "[data-browser] input[inputmode=url]",
        )?.value === "",
    );
    expect((await writes()).at(-1)).toEqual(["cancel"]);
    await btn("Collapse browser panel").tap();
    expect(await previous?.evaluate((el) => el.isConnected)).toBe(false);
    // Even a trusted tap on a retired DOM node reinserted outside the
    // current transcript cannot start a preview in the replacement group.
    await previous?.evaluate((el) => {
      el.setAttribute(
        "style",
        "position:fixed;inset:30px 10px auto;z-index:9999",
      );
      el.addEventListener("click", (event) => event.preventDefault());
      document.body.append(el);
    });
    await previous?.tap();
    expect(await writes()).toHaveLength(10);
    // Missing native replies to cancelled requests must not fill up the
    // workspace queue or prevent the next explicit navigation.
    await revealChatActions(page);
    await btn("Open browser").tap();
    await address.fill("localhost:3000/pending");
    for (let i = 0; i < 33; i++) {
      await address.press("Enter");
      await machine.selectOption(
        (await machine.inputValue()) === "mac" ? "studio" : "mac",
      );
    }
    await address.fill("4000");
    await address.press("Enter");
    expect(await writes()).toHaveLength(77);
    expect((await writes()).at(-1)?.[1]).toBe("http://localhost:4000/");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
