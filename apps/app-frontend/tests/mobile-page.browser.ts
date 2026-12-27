import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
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
