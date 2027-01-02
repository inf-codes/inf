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
    // On two displays the chat takes the list's place. Both sides of the
    // fold stay usable without opening a fullscreen sheet over the editor.
    const files = page.getByRole("complementary", { name: "Workspace files" });
    const changes = page.getByRole("complementary", { name: "Git changes" });
    const resize = page.getByRole("separator", { name: "Resize right panel" });
    await button("More chat actions").tap();
    await button("Open chat files").tap();
    await files.waitFor();
    expect((await files.boundingBox())?.x).toBe(482);
    expect((await page.locator("[data-chat-pane]").boundingBox())?.width).toBe(
      470,
    );
    await button("Open Git changes").tap();
    await changes.waitFor();
    await layout(right);
    const handle = await resize.boundingBox();
    if (!handle) throw Error("Missing touch divider");
    const initial = await changes.evaluate((el) => el.clientWidth);
    const touch = await page.context().newCDPSession(page);
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x - 40, y }],
    });
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect
      .poll(() => changes.evaluate((el) => el.clientWidth))
      .toBe(initial + 40);
    await layout({ edge: "none" });
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect
      .poll(() =>
        page.locator("[data-chat-pane]").evaluate((el) => el.clientWidth),
      )
      .toBe(340);
    expect(await page.getByRole("dialog").count()).toBe(0);
    expect(await changes.isVisible()).toBe(true);
    await resize.press("ArrowRight");
    await expect
      .poll(() =>
        page.locator("[data-chat-pane]").evaluate((el) => el.clientWidth),
      )
      .toBe(352);
    await button("Toggle sidebar").tap();
    await button("Close sidebar").tap();
    await button("Close Git changes").tap();
    await page.setViewportSize({ width: 951, height: 669 });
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
    await expect
      .poll(() => drawer.boundingBox())
      .toEqual({ x: left.inset, y: 0, width: 466 - left.inset, height: 678 });
    expect(
      await drawer.evaluate((el) => getComputedStyle(el).borderRadius),
    ).toBe("0px");
    const limits = button("Limits");
    const bottomGap = () =>
      limits.evaluate((el) => {
        const sheet = el.closest('[data-slot="sheet-content"]');
        if (!sheet) throw Error("Limits outside the chat drawer");
        return (
          sheet.getBoundingClientRect().bottom -
          el.getBoundingClientRect().bottom
        );
      });
    const gap = await bottomGap();
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(12);
    // The WebView can report a bottom inset even with the native bar on
    // the side. It must not lift the footer or its open popover.
    await touch.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { bottom: 34, bottomMax: 34 },
    });
    await layout(right);
    expect(await bottomGap()).toBe(gap);
    await limits.tap();
    const popup = page.getByLabel("Provider limits", { exact: true });
    await popup.waitFor();
    expect(await bottomGap()).toBe(gap);
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
    await button("Close sidebar").tap();
    await drawer.waitFor({ state: "hidden" });
    await button("More chat actions").tap();
    await button("Rename chat").tap();
    const dialog = page.getByRole("dialog", { name: "Rename chat" });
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
    await button("Chats").tap();
    await expect
      .poll(() => drawer.boundingBox())
      .toEqual({ x: 0, y: 0, width: 390, height: 790 });
    expect(await bottomGap()).toBe(gap);
    await button("Close sidebar").tap();
    await touch.detach();
    expect(await input.inputValue()).toBe("Keep my draft");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
