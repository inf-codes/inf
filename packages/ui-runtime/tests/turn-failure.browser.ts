import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import type { Snapshot } from "../src/client";
import { desktopHarness } from "./browser";

test("turn failures explain the next step and keep copyable diagnostics out of the alert", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  const log = page.getByRole("log", { name: /^(Messages|Сообщения)$/ });
  const button = (name: string) =>
    log.getByRole("button", { name, exact: true });
  const alert = log.getByRole("alert");
  const viewport = page.locator("[data-slot=message-viewport]");
  const shot = async (name: string) => {
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: join(home, `${name}.png`),
        animations: "disabled",
      });
  };
  try {
    if (process.env.INF_UI_EVIDENCE) console.log("Error screenshots", home);
    await core.useEchoFixture();
    const { chat } = await core.open("Review settings");
    const sent = await core.conversation("send", {
      chatId: chat.id,
      providerId: "inf.provider-test",
      text: "/fail",
      operationId: crypto.randomUUID(),
    });
    await core.waitFor(sent.id, "failed");
    const original = "process_timeout: Native operation exceeded its deadline";
    let failure = original;
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "language", {
        value: sessionStorage.getItem("test-language") ?? "en-US",
      });
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (value: string) => {
            document.documentElement.dataset.copied = value;
          },
        },
      });
    });
    await page.emulateMedia({ colorScheme: "dark" });
    await connect(page, async (method, params) => {
      const result = await core.call(method, params);
      if (method === "state.snapshot") {
        const state: Snapshot = result;
        const turn = state.turns.find((t) => t.id === sent.id);
        const user = state.messages.find((m) => m.turnId === sent.id);
        if (!turn || !user) throw Error("Missing failed turn");
        turn.error = failure;
        const fixture = state.plugins.find((p) => p.id === turn.providerId);
        if (fixture?.provider) fixture.provider.name = "Codex";
        const ru = failure !== original;
        user.text = ru
          ? "Проверь порядок страниц в настройках."
          : "Check the page order in Settings.";
        state.messages.push({
          id: "partial",
          chatId: chat.id,
          turnId: turn.id,
          role: "assistant",
          text: ru
            ? "Проверил список страниц на компьютере. Теперь проверяю мобильную версию."
            : "The desktop page order looks right. I’m checking the mobile layout now.",
        });
      }
      return result;
    });
    await alert.getByText("The agent ran out of time").waitFor();
    expect(await alert.innerText()).toContain("Review");
    expect(await log.getByText(original).count()).toBe(0);
    const toggle = button("Error details");
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    await shot("timeout-desktop");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await log.getByText(original, { exact: true }).waitFor();
    expect(await alert.innerText()).not.toContain("process_timeout");
    await button("Copy error details").click();
    expect(
      await page.evaluate(() => document.documentElement.dataset.copied),
    ).toBe(original);
    await toggle.click();
    expect(await log.getByText(original).count()).toBe(0);
    failure = `${original} (timeoutMs=172799999)`;
    await page.evaluate(() => sessionStorage.setItem("test-language", "ru-RU"));
    await page.reload();
    await alert.getByText(/48 часов/).waitFor();
    await button("Повторить запрос").waitFor();
    await shot("timeout-desktop-ru");
    await page.setViewportSize({ width: 320, height: 680 });
    await page.reload();
    await alert.getByText(/48 часов/).waitFor();
    await shot("timeout-mobile");
    await button("Подробности ошибки").click();
    await log.getByText(failure, { exact: true }).waitFor();
    expect(
      await viewport.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await shot("timeout-mobile-details");
    await button("Повторить запрос").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(/Только чтение/).waitFor();
    await dialog.getByRole("button", { name: "Отмена" }).click();
    expect((await core.call("state.snapshot")).turns).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
