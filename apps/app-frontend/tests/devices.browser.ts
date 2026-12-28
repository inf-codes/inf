import { expect, test } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright-core";

test("each phone gets its own QR and can be revoked without affecting other phones", async () => {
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
      let render: () => void;
      let current = "";
      let revision = 1;
      let computer: unknown = {};
      const phones: Record<string, unknown> = {};
      const devices: Record<
        string,
        { kind: string; connectedAt: number; managed: boolean }
      > = {};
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
              render = () =>
                args.onUpdate.onmessage({
                  local: "desktop",
                  canPairPhone: true,
                  devices: { ...devices },
                  nodes: {
                    desktop: {
                      online: true,
                      snapshot: {
                        revision: revision++,
                        plugins: {
                          devices: { computer, phones: { ...phones } },
                          node: { platform: "macOS", arch: "arm64" },
                          window: {},
                        },
                      },
                    },
                  },
                });
              window.addEventListener("test-phone", () => {
                devices[current] = {
                  kind: "phone",
                  connectedAt: Date.now(),
                  managed: true,
                };
                render();
              });
              render();
            } else if (
              command === "dispatch" &&
              args.action.plugin === "node" &&
              args.action.action === "ping"
            ) {
              document.body.dataset.ping = args.target;
              return { id: args.target };
            } else if (
              command === "dispatch" &&
              args.action.plugin === "devices"
            ) {
              const { action, payload } = args.action;
              if (args.target !== "desktop") throw Error("not a local request");
              const counts = document.body.dataset;
              counts[action] = String(Number(counts[action] ?? 0) + 1);
              if (action === "profile") {
                computer = payload;
                render();
              }
              if (action === "phoneProfile") {
                const { id, profile } = payload as {
                  id: string;
                  profile: unknown;
                };
                if (!devices[id]) throw new Error("Unknown phone");
                phones[id] = profile;
                render();
              }
              if (action === "pair") {
                current = `mobile-${counts.pair}`;
                return {
                  id: current,
                  qr: Array(21).fill("101010101010101010101"),
                };
              }
              if (action === "cancel") counts.closed = String(payload);
              if (action === "revoke" && typeof payload === "string") {
                delete devices[payload];
                render();
              }
            }
            return null;
          },
        },
      });
    });
    const count = (action: string) =>
      page.locator("body").getAttribute(`data-${action}`);
    const connect = page.getByRole("button", { name: "Connect phone" });
    const image = page.getByRole("img", { name: /Pairing code for mobile-/ });
    const row = (id: string) =>
      page.getByRole("listitem").filter({ hasText: id });
    const revoke = row("mobile-3").getByRole("button", {
      name: "Revoke access",
    });
    await page.goto(`${origin}/#/settings/devices/machines`);
    await connect.waitFor();
    expect(await count("pair")).toBeNull();
    const dialog = page.getByRole("dialog");
    const name = dialog.getByRole("textbox", { name: "Name" });
    const save = dialog.getByRole("button", { name: "Save" });
    const edit = (device: string) =>
      page.getByRole("button", { name: `Edit ${device}`, exact: true });
    await edit("desktop").focus();
    await page.keyboard.press("Enter");
    await name.waitFor();
    await name.fill("x".repeat(49));
    await name.press("Enter");
    await dialog.getByText(/up to 48 characters/).waitFor();
    expect(await count("profile")).toBeNull();
    await name.fill("  My Mac  ");
    await name.press("Tab");
    await page.keyboard.press("ArrowRight");
    expect(
      await dialog.getByRole("radio", { name: "Laptop" }).isChecked(),
    ).toBe(true);
    await save.click();
    await dialog.waitFor({ state: "hidden" });
    await edit("My Mac · desktop").waitFor();
    await row("My Mac").locator("svg[data-icon=laptop]").waitFor();
    await page.getByRole("button", { name: "Check connection" }).click();
    expect(await count("ping")).toBe("desktop");
    await edit("My Mac · desktop").click();
    expect(await name.inputValue()).toBe("My Mac");
    await dialog.getByRole("button", { name: "Reset" }).click();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(await count("profile")).toBe("1");
    await edit("My Mac · desktop").click();
    await dialog.getByRole("button", { name: "Reset" }).click();
    await save.click();
    await edit("desktop").waitFor();
    expect(await count("profile")).toBe("2");
    await connect.click();
    await image.waitFor();
    expect(await count("pair")).toBe("1");
    await page.keyboard.press("Escape");
    await image.waitFor({ state: "hidden" });
    expect(await count("cancel")).toBe("1");
    expect(await count("closed")).toBe("mobile-1");
    await connect.click();
    await image.waitFor();
    await page.clock.fastForward(61_000);
    await image.waitFor({ state: "hidden" });
    expect(await count("cancel")).toBe("2");
    expect(await count("closed")).toBe("mobile-2");
    await page.setViewportSize({ width: 480, height: 520 });
    for (const id of ["mobile-3", "mobile-4"]) {
      await connect.click();
      await image.waitFor();
      expect(await image.getAttribute("aria-label")).toBe(
        `Pairing code for ${id}`,
      );
      await page.evaluate(() => window.dispatchEvent(new Event("test-phone")));
      await image.waitFor({ state: "hidden" });
      await row(id).waitFor();
    }
    await edit("mobile-3").click();
    await name.fill("Phone A");
    await dialog.locator('label[title="Tablet"]').click();
    await save.click();
    await edit("Phone A · mobile-3").waitFor();
    await row("Phone A").locator("svg[data-icon=device-tablet]").waitFor();
    await edit("mobile-4").waitFor();
    await revoke.click();
    const alert = page.getByRole("alertdialog");
    await alert.getByText("Revoke access for Phone A · mobile-3?").waitFor();
    await alert.getByRole("button", { name: "Cancel" }).click();
    await alert.waitFor({ state: "hidden" });
    expect(await count("revoke")).toBeNull();
    await revoke.click();
    await alert.getByRole("button", { name: "Revoke access" }).click();
    await row("mobile-3").waitFor({ state: "hidden" });
    await row("mobile-4").waitFor();
    await connect.waitFor();
    expect(await count("revoke")).toBe("1");
    expect(await count("pair")).toBe("4");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 25_000);
