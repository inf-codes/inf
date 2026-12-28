import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Locator, type Page } from "playwright-core";
import {
  contrast,
  type NamedTheme,
  presets,
} from "../../../plugins/settings/palette";

async function open(page: Page, suggestion?: NamedTheme) {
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
      let scope = "a".repeat(64);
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
      window.addEventListener("fixture-group", () => {
        scope = "b".repeat(64);
        publish();
      });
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
    suggestion
      ? `\`\`\`inf-theme\n${JSON.stringify(suggestion)}\n\`\`\``
      : instructions.slice(instructions.indexOf("```inf-theme")),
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

const hex = (value: string) =>
  "#" +
  value
    .match(/\d+/g)
    ?.slice(0, 3)
    .map((v) => Number(v).toString(16).padStart(2, "0"))
    .join("");

async function checkContrast(page: Page, name: string) {
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save and apply" });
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

test("a long custom theme library keeps distant previews and editor focus", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4500);
    const entries = Object.fromEntries(
      Array.from({ length: 300 }, (_, i) => [
        (i + 1).toString(16).padStart(32, "0"),
        {
          writer: "desktop",
          revision: 1,
          theme: {
            name: `Palette ${String(i + 1).padStart(3, "0")}`,
            colors: presets.purple,
          },
        },
      ]),
    );
    await page.addInitScript(
      (value) => localStorage.setItem("test-library", value),
      JSON.stringify(entries),
    );
    await open(page);
    await page.goto(`${appOrigin}#/settings/settings/appearance`);
    const buttons = page.getByRole("button", { name: /^Edit Palette / });
    await buttons.first().waitFor();
    expect(await buttons.count()).toBeLessThan(80);
    await page
      .locator("[data-list-viewport]")
      .evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const last = page.getByRole("button", { name: "Palette 300", exact: true });
    await last.tap();
    expect(await last.getAttribute("aria-pressed")).toBe("true");
    const edit = page.getByRole("button", { name: "Edit Palette 300" });
    await edit.press("Enter");
    await page.getByRole("textbox", { name: "Theme name" }).waitFor();
    await page.keyboard.press("Escape");
    await edit.and(page.locator(":focus")).waitFor();
    const remove = page.getByRole("button", { name: "Delete Palette 300" });
    await remove.press("Tab");
    await page
      .locator("[data-list-viewport]")
      .evaluate((el) => el.scrollTo(0, 0));
    await page.getByRole("button", { name: "Edit Palette 001" }).waitFor();
    await page.keyboard.press("Shift+Tab");
    await remove.and(page.locator(":focus")).waitFor();
    expect(await buttons.count()).toBeLessThan(80);
    await edit.press("Enter");
    const name = page.getByRole("textbox", { name: "Theme name" });
    await name.fill("Private palette");
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-group")));
    await name.waitFor({ state: "detached" });
    await edit.press("Enter");
    expect(await name.inputValue()).toBe("Palette 300");
  } finally {
    await browser.close();
  }
}, 18000);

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
    expect(await input("Page").inputValue()).toBe(presets.dark.background);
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

test("custom strokes stay subtle until focus and remain independent across edits and portals", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(4000);
    const colors = {
      ...presets.dark,
      background: "#1c1c1c",
      card: "#232323",
      popover: "#272727",
      primary: "#3ECF8E",
      selection: "#1b4033",
      border: "#383838",
      focus: "#a6f1c4",
    };
    await open(page, { name: "Supabase Dark", colors });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const sidebar = page.locator(".workspace-sidebar:visible");
    const css = (locator: Locator, property: string) =>
      locator.evaluate(
        (el, key) => getComputedStyle(el).getPropertyValue(key),
        property,
      );
    const border = async (locator: Locator) =>
      hex(await css(locator, "border-top-color"));
    const bg = async (locator: Locator) =>
      hex(await css(locator, "background-color"));
    const focus = async (locator: Locator, color: string) => {
      expect(await css(locator, "outline-width")).toBe("2px");
      expect(await css(locator, "outline-style")).toBe("solid");
      expect(hex(await css(locator, "outline-color"))).toBe(color);
    };
    await sidebar.getByText("Autumn palette").click();
    await button("Save theme").click();
    await button("Apply on this device").click();
    const applied = button("Applied on this device");
    const composer = page.locator("[data-chat-composer] form");
    const message = composer.locator("textarea");
    const start = sidebar.getByRole("button", { name: "New chat" });
    await page.mouse.move(1, 1);
    for (const control of [start, composer, applied]) {
      expect(await border(control)).toBe(colors.border);
      expect(await css(control, "border-top-width")).toBe("1px");
      expect(await css(control, "outline-style")).toBe("none");
    }
    for (const control of [start, applied]) {
      expect(contrast(await border(control), await bg(control))).toBeLessThan(
        1.6,
      );
      expect(
        contrast(hex(await css(control, "color")), await bg(control)),
      ).toBeGreaterThanOrEqual(4.5);
    }
    await page.keyboard.press("Tab");
    await message.focus();
    await focus(composer, colors.focus);
    expect(await css(message, "outline-style")).toBe("none");
    // Attaching a file switches from a textarea to the inline token editor.
    await page
      .locator('[data-chat-composer] input[type="file"][multiple]')
      .setInputFiles({
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("notes"),
      });
    const rich = composer.locator(".ProseMirror");
    await rich.focus();
    await focus(composer, colors.focus);
    expect(await css(rich, "outline-style")).toBe("none");
    const add = composer.locator("[data-prompt-toolbar] button").first();
    await add.click();
    await page.getByRole("menu").waitFor();
    expect(await css(composer, "outline-style")).toBe("none");
    await page.keyboard.press("Escape");
    await add.and(page.locator(":focus")).waitFor();
    await focus(add, colors.focus);
    expect(await css(composer, "outline-style")).toBe("none");
    await button("Remove notes.txt").click();
    await message.waitFor();
    await button("Plugins").click();
    const search = page.getByRole("searchbox");
    const category = button("Category");
    await category.click();
    const menu = page.getByRole("menu");
    for (const control of [search, category, button("Sort"), menu]) {
      expect(await border(control)).toBe(colors.border);
      expect(contrast(await border(control), await bg(control))).toBeLessThan(
        1.6,
      );
    }
    await page.keyboard.press("ArrowDown");
    await focus(menu.locator(":focus"), colors.focus);
    await page.keyboard.press("Escape");
    await search.focus();
    await focus(search, colors.focus);
    expect(contrast(colors.focus, await bg(search))).toBeGreaterThanOrEqual(3);
    await page.emulateMedia({ contrast: "more" });
    expect(
      contrast(await border(search), await bg(search)),
    ).toBeGreaterThanOrEqual(3);
    await page.emulateMedia({
      contrast: "no-preference",
      forcedColors: "active",
    });
    expect(await css(search, "outline-style")).toBe("solid");
    await page.emulateMedia({ forcedColors: "none" });
    await page.goto(`${appOrigin}#/settings/settings/appearance`);
    const edit = button("Edit Supabase Dark");
    await edit.click();
    const dialog = page.getByRole("dialog");
    const advanced = dialog.getByText("Borders and focus", { exact: true });
    const field = (name: string) =>
      dialog.getByRole("textbox", { name, exact: true });
    const control = field("Fields and buttons");
    const separator = field("Dividers");
    const ring = field("Keyboard focus");
    await advanced.press("Enter");
    expect(await ring.inputValue()).toBe(colors.focus);
    expect(await control.getAttribute("placeholder")).toBe(colors.border);
    await control.fill("#123");
    expect(await button("Save and apply").isDisabled()).toBe(true);
    await control.fill("#545454");
    await separator.fill("#323232");
    await ring.fill("#222222");
    expect(await border(field("Theme name"))).toBe("#545454");
    expect(
      hex(await css(dialog.locator(".border-t").last(), "border-top-color")),
    ).toBe("#323232");
    expect(
      contrast(hex(await css(ring, "outline-color")), await bg(dialog)),
    ).toBeGreaterThanOrEqual(3);
    await button("Save and apply").click();
    await dialog.waitFor({ state: "detached" });
    await page.reload();
    await edit.waitFor();
    expect(hex(await css(sidebar, "border-right-color"))).toBe("#323232");
    await button("Plugins").click();
    await category.click();
    expect(await border(search)).toBe("#545454");
    expect(await border(menu)).toBe(colors.border);
    expect(
      await bg(menu.locator('[data-slot="dropdown-menu-separator"]')),
    ).toBe("#323232");
    await page.keyboard.press("Escape");
    await page.goto(`${appOrigin}#/settings/settings/appearance`);
    await page.setViewportSize({ width: 320, height: 568 });
    await edit.click();
    await advanced.click();
    expect(await control.inputValue()).toBe("#545454");
    expect(await separator.inputValue()).toBe("#323232");
    expect(await ring.inputValue()).toBe("#222222");
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await control.fill("");
    await field("Borders").fill("#383842");
    expect(await border(field("Theme name"))).toBe("#383842");
    await button("Cancel").click();
    expect(await border(button("Create"))).toBe("#545454");
  } finally {
    await browser.close();
  }
}, 20000);
