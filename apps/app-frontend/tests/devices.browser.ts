import { expect, test } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright-core";

test("local phone pairing is explicit, hides the QR, and requires confirmation to revoke", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      locale: "en",
      viewport: { width: 1000, height: 710 },
    });
    page.setDefaultTimeout(4500);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const origin = "https://tauri.localhost";
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        errors.push(url.origin);
        return route.abort();
      }
      const file = url.pathname === "/" ? "index.html" : url.pathname;
      return route.fulfill({ path: join(import.meta.dir, "../dist", file) });
    });
    await page.clock.install();
    await page.addInitScript(() => {
      let render: (paired: boolean) => void;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          async invoke(
            command: string,
            args: {
              onUpdate: { onmessage(state: unknown): void };
              target: string;
              action: { plugin: string; action: string; payload?: unknown };
            },
          ) {
            if (command === "subscribe") {
              render = (paired) =>
                args.onUpdate.onmessage({
                  local: "desktop",
                  phoneSlot: "mobile",
                  devices: paired
                    ? { mobile: { kind: "phone", connectedAt: Date.now() } }
                    : {},
                  nodes: {
                    desktop: {
                      online: true,
                      snapshot: {
                        revision: 1,
                        plugins: {
                          node: { platform: "macOS", arch: "arm64" },
                          window: {},
                        },
                      },
                    },
                  },
                });
              window.addEventListener("test-phone", () => render(true));
              render(false);
            } else if (
              command === "dispatch" &&
              args.action.plugin === "devices"
            ) {
              const { action, payload } = args.action;
              if (args.target !== "desktop") throw Error("not a local request");
              const counts = document.body.dataset;
              counts[action] = String(Number(counts[action] ?? 0) + 1);
              if (action === "pair")
                return Array(21).fill("101010101010101010101");
              if (action === "revoke" && payload === "mobile") render(false);
            }
            return null;
          },
        },
      });
    });
    const count = (action: string) =>
      page.locator("body").getAttribute(`data-${action}`);
    const connect = page.getByRole("button", { name: "Connect phone" });
    const image = page.getByRole("img", { name: "Pairing code for mobile" });
    const revoke = page.getByRole("button", { name: "Revoke access" });
    await page.goto(`${origin}/#/settings/devices/machines`);
    await connect.waitFor();
    expect(await count("pair")).toBeNull();
    await connect.click();
    await image.waitFor();
    expect(await count("pair")).toBe("1");
    await page.keyboard.press("Escape");
    await image.waitFor({ state: "hidden" });
    expect(await count("cancel")).toBe("1");
    await connect.click();
    await image.waitFor();
    await page.clock.fastForward(61_000);
    await image.waitFor({ state: "hidden" });
    expect(await count("cancel")).toBe("2");
    await page.setViewportSize({ width: 480, height: 520 });
    await connect.click();
    await image.waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("test-phone")));
    await image.waitFor({ state: "hidden" });
    await revoke.click();
    const alert = page.getByRole("alertdialog");
    await alert.getByRole("button", { name: "Cancel" }).click();
    await alert.waitFor({ state: "hidden" });
    expect(await count("revoke")).toBeNull();
    await revoke.click();
    await alert.getByRole("button", { name: "Revoke access" }).click();
    await connect.waitFor();
    expect(await count("revoke")).toBe("1");
    expect(await count("pair")).toBe("3");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 25_000);
