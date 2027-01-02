import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { start } from "../../../apps/core/tests/harness";
import { createClient } from "../../../apps/mobile/bridge";
import { desktopHarness, startRelay } from "./browser";
import { mobileHarness, nativeClient } from "./mobile-harness";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const confirmDelete = (page: Page) =>
  page.getByRole("switch", { name: "Ask before deleting a chat" });
const highlight = (page: Page) =>
  page
    .getByLabel("Syntax highlighting", { exact: true })
    .filter({ visible: true })
    .last();
const selected = (page: Page, mode: string) =>
  button(page, mode).and(page.locator('[aria-pressed="true"]')).waitFor();

// The rail applies a CSS order while keeping each plugin mounted.
function firstShortcut(page: Page) {
  return page
    .getByRole("navigation", { name: /^(Tools|Инструменты)$/ })
    .locator("button:visible")
    .evaluateAll(
      (buttons) =>
        buttons.sort((a, b) => {
          const x = a.getBoundingClientRect();
          const y = b.getBoundingClientRect();
          return x.top - y.top || x.left - y.left;
        })[0]?.ariaLabel,
    );
}

async function voiceSettings(page: Page, phone: Page) {
  for (const view of [page, phone]) {
    await button(view, "Voice input").click();
    await view.getByRole("tab", { name: "Off", selected: true }).waitFor();
  }
  await phone.getByRole("tab", { name: "Local", exact: true }).tap();
  await page.getByRole("tab", { name: "Local", selected: true }).waitFor();
  // Listing the real catalog needs neither a model download nor a microphone.
  await button(page, "Download Whisper Tiny").waitFor();
  await page.getByRole("tab", { name: "Off", exact: true }).click();
  await phone.getByRole("tab", { name: "Off", selected: true }).waitFor();
}

async function chatSidebar(page: Page, phone: Page) {
  const divider = (view: Page) =>
    view.getByRole("separator", { name: "Resize sidebar" });
  const width = async (view: Page) =>
    Number(await divider(view).getAttribute("aria-valuenow"));
  const initial = await width(page);
  await divider(page).press("ArrowRight");
  await expect.poll(() => width(phone), { timeout: 8000 }).toBe(initial + 12);
  await divider(phone).press("Enter");
  await expect.poll(() => width(page), { timeout: 8000 }).toBe(initial);

  await button(page, "All projects, Chat filters").click();
  await selected(page, "Group by project");
  await button(page, "All active chats").click();
  for (const view of [page, phone]) {
    await button(view, "Sort chats").click();
    await selected(view, "Recent activity");
  }
  await button(phone, "Needs you first").tap();
  await selected(page, "Needs you first");
  await page.keyboard.press("Escape");

  for (const view of [page, phone]) {
    await button(view, "All projects, Chat filters").click();
    await selected(view, "All active chats");
  }
  await button(phone, "Group by date").tap();
  await selected(page, "Group by date");
  await button(phone, "All projects, Chat filters").tap();
  await selected(phone, "Group by date");
  await button(page, "Group by project").click();
  await selected(phone, "Group by project");
  await button(phone, "All active chats").tap();
  await button(page, "Sort chats").click();
  await selected(page, "Needs you first");
}

test("open desktop and Duo settings share chat preferences, appearance and sidebar shortcuts over the relay", async () => {
  const desktop = await desktopHarness();
  const mobile = await mobileHarness();
  const page = desktop.browser.pages()[0];
  const phone = mobile.page;
  const relay = startRelay();
  const core = start();
  const native = nativeClient();
  const client = createClient(native);
  try {
    const relayUrl = new TextDecoder()
      .decode((await relay.stdout.getReader().read()).value)
      .trim();
    expect(relayUrl).toMatch(/^ws:\/\/127\.0\.0\.1:/);
    await core.call("network.create", { deviceId: "desktop", relayUrl });
    const { token, id } = await core.call("network.invite", {
      deviceId: "duo",
      role: "client",
    });
    const { fingerprint } = await client.join(token);
    await core.call("network.approve", { id, fingerprint });
    await expect.poll(() => client.snapshot().phase).toBe("connected");
    await core.plugin("inf.projects", "open", {
      scratch: true,
      title: "Shared settings",
    });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await phone.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await desktop.connect(page, core.call);
    let requestId = 0;
    await mobile.connect(async (method, params) => {
      const reply = await client.send(
        JSON.stringify({ id: ++requestId, method, params }),
      );
      if (reply.error) throw Error(reply.error);
      return reply.result;
    });
    for (const view of [page, phone]) {
      view.setDefaultTimeout(10_000);
      await button(view, "Settings").click();
      await button(view, "General").click();
      expect(await confirmDelete(view).isChecked()).toBe(true);
    }

    // Keep an unrelated plugin open on the phone as the desktop edits the
    // group language. Neither client should navigate or reload.
    await button(phone, "Voice input").tap();
    const language = (view: Page) => view.locator("#interface-language");
    const choose = async (view: Page, name: string) => {
      await language(view).click();
      await view.getByRole("option", { name, exact: true }).click();
    };
    await choose(page, "Русский");
    await button(page, "Основные").waitFor();
    await phone.getByRole("tab", { name: "Выкл.", selected: true }).waitFor();
    for (const view of [page, phone]) {
      await view.locator('html[lang="ru"]').waitFor();
      await button(view, "Голосовой ввод").waitFor();
    }
    if (process.env.INF_UI_EVIDENCE) {
      console.log("Language screenshots", desktop.home);
      for (const [view, name] of [
        [page, "desktop"],
        [phone, "duo"],
      ] as const)
        await view.screenshot({
          path: join(desktop.home, `${name}.png`),
          animations: "disabled",
        });
    }
    await button(phone, "Основные").tap();
    await phone.setViewportSize({ width: 390, height: 844 });
    const section = phone.getByRole("combobox", { name: "Раздел настроек" });
    await section.filter({ hasText: "Основные" }).waitFor();
    expect(
      await phone.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    if (process.env.INF_UI_EVIDENCE)
      await phone.screenshot({
        path: join(desktop.home, "phone.png"),
        animations: "disabled",
      });
    await choose(phone, "English");
    await phone.setViewportSize({ width: 951, height: 669 });
    for (const view of [page, phone]) {
      await view.locator('html[lang="en"]').waitFor();
      await button(view, "Voice input").waitFor();
    }
    await choose(page, "System default");
    await expect
      .poll(() =>
        phone.evaluate(
          () => document.documentElement.lang === navigator.language,
        ),
      )
      .toBe(true);

    await confirmDelete(phone).tap();
    await expect
      .poll(() => confirmDelete(page).isChecked(), { timeout: 8000 })
      .toBe(false);
    await confirmDelete(page).click();
    await expect
      .poll(() => confirmDelete(phone).isChecked(), { timeout: 8000 })
      .toBe(true);

    await button(page, "Appearance").click();
    await button(phone, "Appearance").tap();
    await button(phone, "OLED").tap();
    await selected(page, "OLED");
    await page.locator('html.dark[data-theme="oled"]').waitFor();
    await highlight(page).click();
    await page.getByRole("option", { name: "Dracula" }).click();
    await phone
      .locator('html.dark[data-theme="oled"][data-code-theme="dracula"]')
      .waitFor();
    await phone.getByText("Dracula", { exact: true }).waitFor();
    await button(page, "Light").click();
    await selected(phone, "Light");
    await phone
      .locator('html:not(.dark)[data-theme="light"][data-code-theme="dracula"]')
      .waitFor();

    // Both clients follow the same setting, but each uses its own OS palette.
    await button(phone, "Follow system").tap();
    await selected(page, "Follow system");
    await page
      .locator('html:not(.dark,[data-theme])[data-code-theme="dracula"]')
      .waitFor();
    await phone
      .locator('html.dark:not([data-theme])[data-code-theme="dracula"]')
      .waitFor();

    // Saving a different field from the same revision must preserve both edits.
    await button(phone, "General").tap();
    await Promise.all([
      button(page, "OLED").click(),
      confirmDelete(phone).tap(),
    ]);
    await phone.locator('html[data-theme="oled"]').waitFor();
    await button(page, "General").click();
    await expect
      .poll(() => confirmDelete(page).isChecked(), { timeout: 8000 })
      .toBe(false);

    for (const view of [page, phone]) {
      expect(await firstShortcut(view)).toBe("Chats");
      await button(view, "Plugins").waitFor();
    }
    await button(phone, "Customize sidebar").tap();
    await button(phone, "Move Devices up").tap();
    await button(phone, "Hide Plugins").tap();
    await button(phone, "Customize sidebar").tap();
    await expect
      .poll(() => firstShortcut(page), { timeout: 8000 })
      .toBe("Devices");
    await button(page, "Plugins").waitFor({ state: "hidden" });

    await choose(page, "Русский");
    for (const view of [page, phone]) {
      await view.locator('html[lang="ru"]').waitFor();
      await expect.poll(() => firstShortcut(view)).toBe("Устройства");
      await button(view, "Плагины").waitFor({ state: "hidden" });
      await button(view, "Провайдеры").waitFor();
    }
    await choose(phone, "Как в системе");
    await button(page, "General").waitFor();

    // A fresh browser context has neither client's local preferences.
    const fresh = await mobile.browser.newPage();
    await desktop.connect(fresh, core.call);
    await fresh
      .locator('html.dark[data-theme="oled"][data-code-theme="dracula"]')
      .waitFor();
    await button(fresh, "Settings").click();
    await button(fresh, "General").click();
    expect(await confirmDelete(fresh).isChecked()).toBe(false);
    expect(await firstShortcut(fresh)).toBe("Devices");
    expect(await button(fresh, "Plugins").isVisible()).toBe(false);
    await fresh.close();

    await voiceSettings(page, phone);
    await button(page, "Customize sidebar").click();
    await button(page, "Restore defaults").click();
    await expect
      .poll(() => firstShortcut(phone), { timeout: 8000 })
      .toBe("Chats");
    await button(phone, "Plugins").waitFor();
    await page.keyboard.press("Escape");
    for (const view of [page, phone]) await button(view, "Chats").click();
    await chatSidebar(page, phone);
    expect(desktop.errors).toEqual([]);
    expect(mobile.errors).toEqual([]);
  } finally {
    await desktop.browser.close();
    await mobile.browser.close();
    native.worker.kill();
    await native.worker.exited;
    await core.stop();
    relay.kill();
    await relay.exited;
  }
}, 60_000);
