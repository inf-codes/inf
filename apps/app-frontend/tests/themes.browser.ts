import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";
import { contrast } from "../../../plugins/settings/palette";

async function open(page: Page) {
  const html = (require("../dist-mobile/page.js") as string)
    .replace(channelMarker, "themes")
    .replace(localeMarker, "en");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({ contentType: "text/html", body: html })
      : route.abort(),
  );
  const instructions = await Bun.file(
    new URL("../../../plugins/settings/instructions.md", import.meta.url),
  ).text();
  await page.addInitScript(
    (block) => {
      const entries: Record<string, Json> = JSON.parse(
        localStorage.getItem("test-library") ?? "{}",
      );
      const scope = "a".repeat(64);
      const now = Date.now();
      const turn = {
        id: "turn",
        status: "completed",
        provider: "demo",
        text: "",
      };
      let revision = 0;
      function publish() {
        const plugins = {
          settings: { scope, themes: entries },
          chats: [
            {
              id: "chat",
              title: "Autumn palette",
              updatedAt: now,
              messageCount: 2,
            },
          ],
          providers: { items: [], turns: { chat: turn } },
        };
        window.__infReceive?.({
          type: "view",
          view: {
            local: null,
            nodes: {
              desktop: {
                online: true,
                snapshot: { revision: ++revision, plugins },
              },
            },
          },
        });
      }
      window.ReactNativeWebView = {
        postMessage(raw) {
          const message: PageMessage = JSON.parse(raw);
          if (message.type === "ready") return publish();
          if (message.type !== "dispatch") return;
          const { id, action, target } = message;
          let Ok: Json = null;
          if (action.action === "messages")
            Ok = {
              hasMore: false,
              messages: [
                {
                  id: 1,
                  text: "Make an inf.codes theme with warm paper and terracotta colors.",
                  role: "user",
                  createdAt: now,
                  turnId: "turn",
                },
                {
                  id: 2,
                  text:
                    "I chose a warm ivory page, dark ink and a clay accent for buttons and links.\n\n" +
                    block,
                  role: "assistant",
                  createdAt: now,
                  turnId: "turn",
                },
              ],
            };
          if (action.action === "details") Ok = turn;
          if (action.plugin === "settings") {
            const input = action.payload as Record<string, Json>;
            if (
              target !== "desktop" ||
              action.action !== "theme" ||
              input.scope !== scope
            )
              throw Error("Unexpected destination");
            const key = String(
              input.id ??
                String(Object.keys(entries).length + 1).padStart(32, "0"),
            );
            const entry = {
              theme: input.theme ?? null,
              revision: Number(input.revision ?? 0) + 1,
              writer: target,
            };
            entries[key] = entry;
            Ok = { id: key, entry };
            localStorage.setItem("test-library", JSON.stringify(entries));
            publish();
          }
          window.__infReceive?.({ type: "response", id, result: { Ok } });
        },
      };
    },
    instructions.slice(instructions.indexOf("```inf-theme")),
  );
  await page.goto(appOrigin);
}

async function capture(page: Page, name: string) {
  if (process.env.INF_THEME_PREVIEW_DIR) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: `${process.env.INF_THEME_PREVIEW_DIR}/${name}.png`,
      animations: "disabled",
    });
  }
}

async function checkContrast(page: Page, name: string) {
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save and apply" });
  const hex = (value: string) =>
    "#" +
    value
      .match(/\d+/g)
      ?.slice(0, 3)
      .map((v) => Number(v).toString(16).padStart(2, "0"))
      .join("");
  const pair = async (locator: typeof save) =>
    locator.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.color, style.backgroundColor];
    });
  const ratio = async (locator: typeof save) => {
    const [fg, bg] = (await pair(locator)).map(hex);
    return contrast(fg, bg);
  };
  await dialog.getByRole("textbox", { name: "Theme name" }).focus();
  await page.keyboard.press("Shift+Tab");
  await save.focus();
  expect(await save.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe(
    "solid",
  );
  const focus = await save.evaluate((el) => getComputedStyle(el).outlineColor);
  const surface = await dialog.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  const selected = page.locator('.workspace-sidebar [aria-current="page"]');
  const results = {
    selected: contrast(
      hex(await selected.evaluate((el) => getComputedStyle(el).color)),
      hex(
        await selected
          .locator("span.absolute")
          .evaluate((el) => getComputedStyle(el).backgroundColor),
      ),
    ),
    text: await ratio(dialog),
    button: await ratio(save),
    focus: contrast(hex(focus), hex(surface)),
    secondary: contrast(
      hex(
        await dialog
          .locator('[data-slot="dialog-description"]')
          .evaluate((el) => getComputedStyle(el).color),
      ),
      hex(surface),
    ),
  };
  await save.hover();
  const hover = await ratio(save);
  if (process.env.INF_THEME_PREVIEW_DIR)
    console.log(name, { ...results, hover });
  expect(results.text).toBeGreaterThanOrEqual(4.5);
  expect(results.selected).toBeGreaterThanOrEqual(4.5);
  expect(results.secondary).toBeGreaterThanOrEqual(4.5);
  expect(results.button).toBeGreaterThanOrEqual(4.5);
  expect(hover).toBeGreaterThanOrEqual(4.5);
  expect(results.focus).toBeGreaterThanOrEqual(3);
}

test("a reply card saves only on demand and the editor previews, restores and syncs palettes", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 840 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await open(page);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const input = (name: string) =>
      dialog.getByRole("textbox", { name, exact: true });
    const settings = () =>
      page.goto(`${appOrigin}#/settings/settings/appearance`);
    await page
      .locator(".workspace-sidebar")
      .getByText("Autumn palette", { exact: true })
      .click();
    await button("Save theme").waitFor();
    expect(
      await page.evaluate(() => localStorage.getItem("test-library")),
    ).toBeNull();
    await capture(page, "chat-desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    await capture(page, "chat-phone");
    await button("Save theme").click();
    await button("Apply on this device").waitFor();
    expect(await page.locator("html").getAttribute("data-theme")).toBe("dark");
    await settings();
    await button("Clay").waitFor();
    await page.setViewportSize({ width: 1280, height: 840 });
    await button("Create").press("Enter");
    await input("Theme name").fill("Plum");
    await button("Purple").click();
    const picker = dialog.locator('input[type="color"]').first();
    await picker.fill("#20182d");
    expect(await input("Page").inputValue()).toBe("#20182d");
    await input("Page").fill("#1e172c");
    await capture(page, "editor-desktop");
    await checkContrast(page, "purple");
    await input("Page").fill("url(x)");
    expect(await button("Save and apply").isDisabled()).toBe(true);
    await button("Reset changes").click();
    expect(await input("Page").inputValue()).toBe("#181818");
    await button("Red").click();
    await page.keyboard.press("Escape");
    expect(await page.locator("html").getAttribute("data-theme")).toBe("dark");
    await button("Create").click();
    await button("Purple").click();
    await input("Theme name").fill("Plum");
    await button("Save and apply").click();
    await button("Plum").waitFor();
    await capture(page, "purple-desktop");
    await page.reload();
    await button("Plum").waitFor();
    expect(await button("Plum").getAttribute("aria-pressed")).toBe("true");
    await button("Duplicate Plum").click();
    await input("Theme name").fill("Cranberry");
    await button("Red").click();
    await checkContrast(page, "red");
    await button("Save and apply").click();
    await button("Cranberry").waitFor();
    await capture(page, "red-desktop");
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    phone.setDefaultTimeout(4000);
    phone.on("pageerror", (error) => errors.push(error.message));
    const saved = await page.evaluate(
      () => localStorage.getItem("test-library") ?? "",
    );
    await phone.addInitScript(
      (value) => localStorage.setItem("test-library", value),
      saved,
    );
    await open(phone);
    await phone.goto(`${appOrigin}#/settings/settings/appearance`);
    const tap = (name: string) =>
      phone.getByRole("button", { name, exact: true }).tap();
    expect(
      await phone
        .getByRole("button", { name: "Dark", exact: true })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await tap("Plum");
    await capture(phone, "purple-phone");
    await tap("Cranberry");
    await capture(phone, "red-phone");
    await tap("Edit Cranberry");
    await capture(phone, "editor-phone");
    await phone.setViewportSize({ width: 320, height: 568 });
    expect(
      await phone
        .getByRole("dialog")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await phone.getByRole("textbox", { name: "Theme name" }).fill("Cherry");
    await phone
      .getByRole("textbox", { name: "Borders", exact: true })
      .fill("#dc818a");
    await tap("Save and apply");
    await tap("Delete Cherry");
    await tap("Cancel");
    await tap("Delete Cherry");
    await tap("Delete");
    await phone.getByRole("dialog").waitFor({ state: "detached" });
    expect(
      await phone
        .getByRole("button", { name: "Dark", exact: true })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
