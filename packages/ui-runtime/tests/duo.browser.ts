import { expect, test } from "bun:test";
import { start } from "../../../apps/core/tests/harness";
import type { BarPlacement } from "../../../apps/mobile/layout";
import { mobileHarness } from "./mobile-harness";

test("Duo uses one rail, protects the fold and preserves chat across displays", async () => {
  const { browser, page, errors, connect } = await mobileHarness();
  const core = start();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const rail = page.getByRole("navigation", { name: "Tools" });
  const input = page.locator("[data-prompt-body] textarea");
  const sidebar = page.locator("aside.workspace-sidebar");
  const grip = page.locator(".sidebar-grip");
  const right = {
    edge: "right",
    inset: 84,
    top: 120,
    bottom: 20,
    width: 48,
    offset: 12,
  } as const;
  const left = { ...right, edge: "left", inset: 76 } as const;
  async function layout(bar: BarPlacement) {
    await page.evaluate((bar) => window.__infLayout?.(bar), bar);
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await core.useEchoFixture();
    await core.open("On both displays");
    await connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "desktop", role: "node", online: true }],
        };
      if (method !== "network.call") throw Error(method);
      const call = params as { method: string; params: object };
      return core.call(call.method, call.params);
    });
    await input.fill("Keep my draft");
    await layout(right);
    expect(await rail.boundingBox()).toEqual({
      x: 891,
      y: 120,
      width: 48,
      height: 529,
    });
    expect(
      await rail.locator("button").evaluateAll((buttons) =>
        buttons.every((button) => {
          const { top, bottom, left, right, height } =
            button.getBoundingClientRect();
          return (
            top >= 120 &&
            bottom <= 649 &&
            left >= 891 &&
            right <= 939 &&
            height >= 44
          );
        }),
      ),
    ).toBe(true);
    await grip.press("ArrowRight");
    const saved = (await sidebar.boundingBox())?.width;
    await button("Devices").tap();
    const settings = page.getByRole("main", { name: "Settings" });
    await settings.getByRole("heading", { name: "Inf Devices" }).waitFor();
    expect(await settings.boundingBox()).toEqual({
      x: 0,
      y: 50,
      width: 867,
      height: 619,
    });
    await layout({ ...right, division: 470, gap: 12 });
    await page.waitForFunction(
      () =>
        document.querySelector("nav.workspace-sidebar")?.getBoundingClientRect()
          .right === 470,
    );
    expect(
      (
        await page
          .locator(".workspace-titlebar:visible .workspace-navigation")
          .boundingBox()
      )?.width,
    ).toBe(470);
    expect(
      (await settings.locator("[data-list-viewport]").first().boundingBox())?.x,
    ).toBe(482);
    await button("Close settings").tap();
    expect(await grip.count()).toBe(0);
    expect((await page.locator("[data-chat-pane]").boundingBox())?.x).toBe(482);
    await layout(left);
    await grip.waitFor();
    expect((await rail.boundingBox())?.x).toBe(12);
    expect((await sidebar.boundingBox())?.x).toBe(76);
    expect((await sidebar.boundingBox())?.width).toBe(saved);
    await page.setViewportSize({ width: 951, height: 300 });
    await button("Settings").tap();
    await button("Close settings").tap();
    await page.setViewportSize({ width: 466, height: 678 });
    await button("Toggle sidebar").tap();
    const drawer = page.locator('[data-slot="sheet-content"]');
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-slot="sheet-content"]')
          ?.getBoundingClientRect().x === 76,
    );
    expect((await drawer.boundingBox())?.x).toBe(76);
    await button("Close sidebar").tap();
    await drawer.waitFor({ state: "hidden" });
    await layout(right);
    await button("Rename chat").tap();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    expect(
      await dialog.evaluate((el) => el.getBoundingClientRect().right),
    ).toBeLessThan(382);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 390, height: 790 });
    await layout({ edge: "none" });
    expect((await rail.boundingBox())?.width).toBe(390);
    expect(await page.locator("[data-vertical-bar]").count()).toBe(0);
    expect(
      await page.evaluate(() =>
        document.documentElement.style.getPropertyValue("--bar-inset"),
      ),
    ).toBe("");
    expect(await input.inputValue()).toBe("Keep my draft");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
