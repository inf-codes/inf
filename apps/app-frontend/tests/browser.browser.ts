import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium } from "playwright-core";

test("the right panel and mobile screen share a tab without routing browser input to chat", async () => {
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
      let id: string | null = null;
      let online = true,
        revision = 0,
        narrow = false,
        ratio = 0,
        locked = false;
      const writes: unknown[] = [];
      const publish = () => {
        revision++;
        const machine = (id: string | null, online: boolean) => ({
          online,
          snapshot: {
            revision,
            plugins: {
              browser: { id, controller: locked ? "computer" : null },
              chats: [],
              projects: [],
            },
          },
        });
        window.__infReceive?.({
          type: "view",
          view: {
            local: null,
            nodes: { mac: machine(id, online), other: machine(null, true) },
          },
        });
      };
      window.addEventListener("takeover", () => {
        locked = !locked;
        publish();
      });
      window.addEventListener("network-change", () => {
        online = !online;
        publish();
      });
      window.ReactNativeWebView = {
        postMessage(raw) {
          const msg: PageMessage = JSON.parse(raw);
          if (msg.type === "ready") return publish();
          if (msg.type !== "dispatch") return;
          const reply = (Ok: Json) =>
            window.__infReceive?.({
              type: "response",
              id: msg.id,
              result: { Ok },
            });
          const { target, action } = msg;
          if (action.plugin !== "browser") return reply(null);
          const payload = action.payload as {
            id: string;
            event: { type: string; narrow: boolean; ratio?: number };
            after: number;
          };
          if (action.action === "frame") {
            if (target !== "mac" || !online || payload.id !== id)
              throw Error("wrong browser session");

            const canvas = document.createElement("canvas");
            canvas.width = narrow ? 390 : 1280;
            canvas.height = ratio
              ? Math.round(canvas.width / ratio)
              : narrow
                ? 740
                : 800;
            const ctx = canvas.getContext("2d");
            if (!ctx) throw Error();
            ctx.fillStyle = "#f5f5f5";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = "#222";
            ctx.font = "bold 32px sans-serif";
            ctx.fillText("Local page", 35, 75);
            return window.setTimeout(
              () =>
                reply({
                  url: "http://localhost:3000/",
                  narrow,
                  back: false,
                  forward: false,
                  width: canvas.width,
                  height: canvas.height,
                  cursor: payload.after + 3,
                  images: Array(3).fill(
                    canvas.toDataURL("image/jpeg").split(",")[1],
                  ),
                }),
              50,
            );
          }
          writes.push({ target, action: action.action, payload });
          document.body.dataset.writes = JSON.stringify(writes);
          if (action.action === "open") {
            id = "tab-a";
            reply({ id });
            return publish();
          }
          if (action.action === "close") {
            id = null;
            reply(true);
            return publish();
          }
          if (payload.event.type === "viewport") {
            narrow = payload.event.narrow;
            ratio = payload.event.ratio ?? 0;
          }
          reply(true);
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
    const address = page.getByLabel("Localhost address");
    await address.fill("3000");
    await btn("Go").click();
    const surface = btn("Page on computer");
    await surface.waitFor();
    const fit = () =>
      page.waitForFunction(() => {
        const screen = document.querySelector("[data-browser] canvas");
        const parent = screen?.parentElement?.parentElement;
        return (
          screen &&
          parent &&
          Math.abs(parent.clientHeight - screen.clientHeight) <= 1 &&
          Math.abs(parent.clientWidth - screen.clientWidth) <= 1
        );
      });
    await fit();
    const writes = async () =>
      JSON.parse(
        (await page.locator("body").getAttribute("data-writes")) ?? "[]",
      );
    expect((await writes())[0]).toEqual({
      target: "mac",
      action: "open",
      payload: { url: "http://localhost:3000", narrow: false },
    });
    const main = page.locator("main");
    const box = await main.boundingBox();
    expect(
      box &&
        box.width > 300 &&
        box.x + box.width <= ((await panel.boundingBox())?.x ?? 0) + 1,
    ).toBe(true);
    const width = await panel.evaluate((el) => el.clientWidth);
    await page.getByLabel("Browser width").press("ArrowRight");
    expect(await panel.evaluate((el) => el.clientWidth)).toBeLessThan(width);
    await fit();
    await page.setViewportSize({ width: 940, height: 669 });
    await fit();
    await btn("Expand browser").tap();
    await fit();
    expect(await main.isVisible()).toBe(false);
    await btn("Restore browser panel").tap();
    await fit();
    expect(await main.isVisible()).toBe(true);
    if (process.env.BROWSER_SHOTS)
      await page.screenshot({
        path: `${process.env.BROWSER_SHOTS}/desktop.png`,
      });
    await page.setViewportSize({ width: 790, height: 740 });
    await page.waitForFunction(
      () => (document.querySelector("main")?.clientWidth ?? 0) >= 320,
    );
    expect(await panel.evaluate((el) => el.clientWidth)).toBeGreaterThan(310);
    await page.setViewportSize({ width: 390, height: 778 });
    expect(await main.isVisible()).toBe(false);
    await btn("Use phone width").tap();
    await btn("Use desktop width").waitFor();
    await fit();
    const rect = await surface.boundingBox();
    if (!rect) throw Error();
    expect(Math.abs(rect.width - 390)).toBeLessThan(2);
    await surface.tap();
    const click = (await writes()).at(-1);
    expect(click.payload.id).toBe("tab-a");
    expect(click.payload.event.type).toBe("click");
    expect(click.payload.event.x).toBeCloseTo(0.5, 2);
    expect(click.payload.event.y).toBeCloseTo(0.5, 2);
    await page.mouse.move(rect.x + 60, rect.y + 180);
    await page.mouse.down();
    await page.mouse.move(rect.x + 60, rect.y + 30);
    await page.mouse.up();
    await page.waitForFunction(() =>
      document.body.dataset.writes?.includes('"scroll"'),
    );
    expect((await writes()).at(-1).payload.event.dy).toBeGreaterThan(0);
    await btn("Keyboard").tap();
    expect(
      await page
        .getByLabel("Text for page")
        .evaluate((el) => el === document.activeElement),
    ).toBe(true);
    await fit();
    await page.getByLabel("Text for page").fill("Привет");
    await btn("Insert text").tap();
    expect((await writes()).at(-1).payload.event).toEqual({
      type: "text",
      text: "Привет",
    });
    if (process.env.BROWSER_SHOTS)
      await page.screenshot({ path: `${process.env.BROWSER_SHOTS}/phone.png` });
    await btn("Collapse browser panel").tap();
    expect(await draft.inputValue()).toBe("Keep me");
    await btn("Open browser").tap();
    await surface.waitFor();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("network-change")),
    );
    await panel.getByText("Computer offline", { exact: true }).waitFor();
    expect(await surface.count()).toBe(0);
    await page.evaluate(() =>
      window.dispatchEvent(new Event("network-change")),
    );
    await surface.waitFor();
    await panel.getByRole("combobox").selectOption("other");
    expect(await surface.count()).toBe(0);
    await panel.getByRole("combobox").selectOption("mac");
    await surface.waitFor();
    const takeover = () =>
      page.evaluate(() => window.dispatchEvent(new Event("takeover")));
    await takeover();
    await panel.getByText("Controlled from computer").waitFor();
    expect(await btn("Close tab on all devices").count()).toBe(0);
    expect(await btn("Keyboard").count()).toBe(0);
    await takeover();
    await btn("Close tab on all devices").tap();
    await panel.getByText("Open localhost on your computer").waitFor();
    expect(
      (await writes())
        .filter(
          (item: { payload: { event?: { ratio?: number } } }) =>
            !item.payload.event?.ratio,
        )
        .map((item: { action: string }) => item.action),
    ).toEqual(["open", "input", "input", "input", "close"]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
