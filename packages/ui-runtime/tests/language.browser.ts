import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("system changes update mounted chat controls without rewriting drafts, titles or a manual language", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const core = start();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const input = (name: string) =>
    page.getByRole("textbox", { name, exact: true });
  const changeSystem = (tag: string) =>
    page.evaluate((value) => {
      Object.defineProperty(navigator, "language", {
        value,
        configurable: true,
      });
      window.dispatchEvent(new Event("languagechange"));
    }, tag);
  try {
    await core.useEchoFixture();
    await core.open("Open chat");
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "language", {
        value: "en-US",
        configurable: true,
      }),
    );
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await connect(page, core.call);
    await button("Open chat").click();
    await input("Message").fill("Save note {count} · New chat");
    const original = await input("Message").elementHandle();
    await changeSystem("ru-RU");
    await page.locator('html[lang="ru-RU"]').waitFor();
    await button("Настройки").waitFor();
    await button("Все проекты, Фильтры чатов").waitFor();
    await button("Open chat").waitFor();
    await input("Сообщение").waitFor();
    expect(await input("Сообщение").inputValue()).toBe(
      "Save note {count} · New chat",
    );
    expect(
      await input("Сообщение").evaluate(
        (el, before) => el === before,
        original,
      ),
    ).toBe(true);
    if (process.env.INF_UI_EVIDENCE) {
      console.log("Translated chat", home);
      await page.screenshot({
        path: join(home, "chat.png"),
        animations: "disabled",
      });
    }
    await changeSystem("ar-EG");
    await page.locator('html[lang="ar-EG"][dir="rtl"]').waitFor();
    const { revision } = await core.plugin("inf.preferences", "read");
    await core.plugin("inf.preferences", "patch", {
      expectedRevision: revision,
      includeLocale: true,
      changes: { "inf.codes.locale": "es-419" },
    });
    await page.locator('html[lang="es-419"][dir="ltr"]').waitFor();
    await input("Message").waitFor();
    await changeSystem("ru");
    expect(await page.locator("html").getAttribute("lang")).toBe("es-419");
    expect(await input("Message").inputValue()).toBe(
      "Save note {count} · New chat",
    );
    await page.reload();
    await page.locator('html[lang="es-419"]').waitFor();
    await button("Settings").waitFor();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
