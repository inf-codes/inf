import { expect, test } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright-core";

test("the packaged desktop checks in the background and waits for a local restart", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      locale: "ru",
      viewport: { width: 1080, height: 750 },
    });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const origin = "https://tauri.localhost";
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        errors.push(url.href);
        return route.abort();
      }
      const file = url.pathname === "/" ? "index.html" : url.pathname;
      return route.fulfill({ path: join(import.meta.dir, "../dist", file) });
    });
    await page.clock.install();
    await page.addInitScript(() => {
      let checks = 0;
      let installs = 0;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          async invoke(
            command: string,
            args: {
              onUpdate: { onmessage(view: unknown): void };
              onProgress: { onmessage(percent: number | null): void };
              version: string;
              locale: string;
            },
          ) {
            const data = document.body.dataset;
            if (command === "open_web_link") {
              data.link = JSON.stringify(args);
            } else if (command === "subscribe") {
              args.onUpdate.onmessage({ local: null, nodes: {} });
            } else if (command === "desktop_update_info") {
              return location.search ? null : { current: "1.0.0", ready: null };
            } else if (command === "check_desktop_update") {
              data.checks = String(++checks);
              if (checks === 1) throw "check";
              if (checks === 2) return null;
              if (checks === 3) throw "signature";
              args.onProgress.onmessage(null);
              args.onProgress.onmessage(42);
              await new Promise((resolve) =>
                window.addEventListener("finish", resolve, { once: true }),
              );
              args.onProgress.onmessage(100);
              return "1.1.0";
            } else if (command === "install_desktop_update") {
              data.installs = String(++installs);
              data.version = args.version;
              data.locale = args.locale;
              if (installs === 2) throw "install";
              // Simulate cancellation in the native confirmation dialog.
            } else if (command !== "dispatch") {
              data.unexpected = command;
            }
          },
        },
      });
    });

    const settings = "#/settings/settings/general";
    await page.goto(`${origin}/${settings}`);
    const panel = page.getByRole("region", { name: "Обновления приложения" });
    const check = panel.getByRole("button", { name: "Проверить обновления" });
    const auto = panel.getByRole("switch", {
      name: "Автоматически загружать обновления",
    });
    const count = (name: string) =>
      page.locator("body").getAttribute(`data-${name}`);
    await panel.getByText("inf.codes 1.0.0").waitFor();
    const main = page.getByRole("main");
    expect(await main.getByRole("radiogroup").count()).toBe(0);
    expect(await main.getByRole("switch").count()).toBe(1);
    expect(await main.locator("[data-theme-preview]").count()).toBe(0);
    await panel.getByText(/Не удалось проверить/).waitFor();
    expect(await auto.isChecked()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await panel.getByText("Установлена последняя версия").waitFor();
    await page.clock.fastForward(6 * 60 * 60 * 1000);
    await panel.getByText(/Установка заблокирована/).waitFor();
    expect(await count("installs")).toBeNull();

    await check.click();
    await panel.getByText(/42%/).waitFor();
    expect(await check.isDisabled()).toBe(true);
    await page.clock.fastForward(6 * 60 * 60 * 1000);
    expect(await count("checks")).toBe("4");
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    await page.evaluate(() => window.dispatchEvent(new Event("finish")));
    const indicator = page.getByRole("button", {
      name: "Версия 1.1.0 готова к установке",
    });
    await indicator.waitFor();
    expect(await count("installs")).toBeNull();
    await indicator.click();
    expect(await count("installs")).toBe("1");
    expect(await count("version")).toBe("1.1.0");
    expect(await count("locale")).toBe("ru");

    await page.getByRole("button", { name: "Настройки", exact: true }).click();
    await page.waitForURL("**/#/settings/devices/machines");
    const sections = page.getByRole("navigation", { name: "Раздел настроек" });
    expect(await sections.getByRole("button").first().innerText()).toBe(
      "Inf Devices",
    );
    await sections.getByRole("button", { name: "Основные" }).click();
    await page.setViewportSize({ width: 480, height: 500 });
    const install = panel.getByRole("button", {
      name: "Установить и перезапустить",
    });
    await panel.getByRole("link", { name: "Что нового" }).click();
    expect(await count("link")).toBe(
      JSON.stringify({
        url: "https://github.com/inf-codes/inf/releases/tag/v1.1.0",
      }),
    );
    await install.click();
    await panel.getByText(/Не удалось установить/).waitFor();
    await install.click();
    await panel.getByText(/готова к установке/).waitFor();
    expect(await count("installs")).toBe("3");
    expect(
      await panel.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return Array.from(node.querySelectorAll("button, label, h4, p")).every(
          (control) => {
            const rect = control.getBoundingClientRect();
            return rect.left >= bounds.left && rect.right <= bounds.right;
          },
        );
      }),
    ).toBe(true);

    await auto.click();
    await page.reload();
    await panel.waitFor();
    expect(await auto.isChecked()).toBe(false);
    await page.clock.fastForward(6 * 60 * 60 * 1000);
    expect(await count("checks")).toBeNull();
    await check.click();
    await panel.getByText(/Не удалось проверить/).waitFor();
    expect(await count("checks")).toBe("1");
    await auto.click();
    await panel.getByText("Установлена последняя версия").waitFor();
    expect(await count("unexpected")).toBeNull();

    await page.evaluate(() => localStorage.setItem("inf.codes.language", "en"));
    await page.reload();
    const english = page.getByRole("region", { name: "App updates" });
    await english.getByText(/Couldn't check for updates/).waitFor();
    await english.getByRole("button", { name: "Check for updates" }).click();
    await english.getByText("You're up to date").waitFor();
    expect(await count("checks")).toBe("2");

    await page.evaluate(() => localStorage.setItem("inf.codes.language", "ru"));
    await page.goto(`${origin}/?unsigned${settings}`);
    await page.getByText(/Проверять обновления можно/).waitFor();
    expect(await panel.count()).toBe(0);
    expect(await count("checks")).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30_000);
