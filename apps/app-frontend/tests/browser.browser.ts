import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium } from "playwright-core";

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
    expect(
      await panel.locator("iframe,canvas,input[inputmode=url]").count(),
    ).toBe(0);
    expect(await page.locator("body").getAttribute("data-writes")).toBeNull();
    await open.tap();
    await btn("Collapse browser panel").tap();
    expect(await draft.inputValue()).toBe("Keep me");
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
    await panel.getByText("Open localhost on your computer").waitFor();
    await machine.selectOption("mac");
    await open.waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("revoke")));
    await panel.getByText("Open localhost on your computer").waitFor();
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
