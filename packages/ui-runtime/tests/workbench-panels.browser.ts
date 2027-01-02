import { expect, test } from "bun:test";
import type { Locator, Page } from "playwright-core";
import { start } from "../../../apps/core/tests/harness";
import type { LocalViews, Selection } from "../src";
import { desktopHarness } from "./browser";

// Install views after boot to exercise the same live catalog as plugin updates.
// Nothing in the shipped workbench depends on these IDs or labels.
async function installTools(page: Page) {
  await page.evaluate(() => {
    const { register, modules } = (
      window as unknown as {
        __INF_UI__: {
          register: LocalViews["register"];
          modules: { react: typeof import("react") };
        };
      }
    ).__INF_UI__;
    const bottom = "workbench.panel.bottom/v1";
    const status = "workbench.status/v1";
    for (const [id, name] of [
      ["studio.output", "Output"],
      ["studio.checks", "Checks"],
    ]) {
      register(
        {
          id,
          name,
          version: "1.0.0",
          permissions: [],
          requires: { uiApi: "^1.0.0", slots: [bottom, status] },
        },
        (ui) => {
          ui.slots.add<Selection>(bottom, ({ bottomPanel, chat }) =>
            bottomPanel?.active === id
              ? modules.react.createElement(
                  "pre",
                  {},
                  `${name} · ${chat?.title}`,
                )
              : null,
          );
          ui.slots.add<Selection>(status, ({ bottomPanel }) =>
            modules.react.createElement(
              "button",
              {
                type: "button",
                onClick: () => bottomPanel?.show(id),
              },
              `Open ${name}`,
            ),
          );
        },
      );
    }
  });
}

async function drag(page: Page, handle: Locator, x: number, y: number) {
  const box = await handle.boundingBox();
  if (!box) throw Error("Missing panel divider");
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + x, cy + y, { steps: 4 });
  await page.mouse.up();
}
const size = (handle: Locator) =>
  handle.getAttribute("aria-valuenow").then(Number);

test("workbench slots tile the window and preserve independent sizes and per-chat tabs", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const core = start();
  try {
    await core.useEchoFixture();
    const { workspace } = await core.open("Review the release");
    await core.plugin("inf.projects", "chat", {
      workspaceId: workspace.id,
      title: "Test a panel",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await connect(page, core.call);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const grip = (name: string) => page.getByRole("separator", { name });
    const left = grip("Resize sidebar");
    const right = grip("Resize right panel");
    const bottom = grip("Resize bottom panel");
    const main = page.locator("[data-chat-pane]");
    const footer = page.locator(".workspace-status");
    const files = page.getByRole("complementary", { name: "Workspace files" });
    const output = page.locator(".workspace-bottom");
    await button("Test a panel").click();
    await expect
      .poll(() => main.boundingBox())
      .toEqual({ x: 388, y: 48, width: 1052, height: 824 });
    const titlebar = page.locator("header.workspace-titlebar:visible");
    expect(await titlebar.boundingBox()).toEqual({
      x: 0,
      y: 0,
      width: 1440,
      height: 48,
    });
    // The titlebar has a continuous surface behind all three macOS window
    // controls. The sidebar border and rail must never run through them.
    const navigation = titlebar.locator(".workspace-navigation");
    expect(
      await navigation.evaluate((el) => {
        const css = getComputedStyle(el);
        return [css.backgroundColor, css.backgroundImage, css.borderRightWidth];
      }),
    ).toEqual(["rgba(0, 0, 0, 0)", "none", "0px"]);
    expect(await page.locator(".workspace-rail").boundingBox()).toEqual({
      x: 0,
      y: 48,
      width: 64,
      height: 824,
    });
    const edges = await page.evaluate(() => {
      const style = (selector: string) =>
        getComputedStyle(document.querySelector(selector) as HTMLElement);
      return [
        style(".workspace-titlebar").borderBottom,
        style(".workspace-rail").borderInlineEnd,
        style(".workspace-sidebar").borderInlineEnd,
        style("[data-chat-directory] > header").borderBottom,
        style("[data-chat-archive]").borderTop,
        style(".workspace-status").borderTop,
      ];
    });
    expect(edges[0]).toMatch(/^1px solid /);
    expect(new Set(edges).size).toBe(1);
    expect(await footer.locator("[data-chat-destination]").count()).toBe(0);
    const destination = page.locator(
      "[data-chat-composer] [data-chat-destination]",
    );
    await destination.waitFor();
    expect(
      await destination.evaluate((el) => {
        const form = el.parentElement?.querySelector("form");
        return (
          form &&
          el.getBoundingClientRect().top >= form.getBoundingClientRect().bottom
        );
      }),
    ).toBeTrue();
    expect(await footer.boundingBox()).toEqual({
      x: 0,
      y: 872,
      width: 1440,
      height: 28,
    });
    expect(await size(left)).toBe(324);
    expect(
      await page
        .locator(".workspace-panels")
        .evaluate((el) => getComputedStyle(el).borderRadius),
    ).toBe("0px");
    expect(await button("Toggle bottom panel").count()).toBe(0);
    expect(await output.count()).toBe(0);
    await installTools(page);
    await button("Open Output").click();
    await output.getByText("Output · Test a panel").waitFor();
    expect(await size(bottom)).toBe(212);
    expect(await output.boundingBox()).toEqual({
      x: 388,
      y: 660,
      width: 1052,
      height: 212,
    });
    const editor = page.locator("[data-prompt-body] textarea");
    await editor.fill("Draft kept across all layouts");
    await button("Open chat files").click();
    await files.getByRole("tab", { name: "Files", selected: true }).waitFor();
    expect(await size(right)).toBe(416);
    expect(await main.boundingBox()).toEqual({
      x: 388,
      y: 48,
      width: 636,
      height: 612,
    });
    expect(await output.boundingBox()).toEqual({
      x: 388,
      y: 660,
      width: 636,
      height: 212,
    });
    expect(await files.boundingBox()).toEqual({
      x: 1024,
      y: 48,
      width: 416,
      height: 824,
    });
    expect(
      (await files.locator(".workspace-tabbar").boundingBox())?.height,
    ).toBe(
      (await page.locator("[data-chat-directory] > header").boundingBox())
        ?.height,
    );

    await drag(page, left, 20, 0);
    await drag(page, right, -30, 0);
    await drag(page, bottom, 0, -36);
    expect(await size(left)).toBe(344);
    expect(await size(right)).toBe(446);
    expect(await size(bottom)).toBe(248);
    expect(await output.boundingBox()).toEqual({
      x: 408,
      y: 624,
      width: 586,
      height: 248,
    });
    expect(await files.boundingBox()).toEqual({
      x: 994,
      y: 48,
      width: 446,
      height: 824,
    });
    expect(await titlebar.boundingBox()).toEqual({
      x: 0,
      y: 0,
      width: 1440,
      height: 48,
    });
    await bottom.press("ArrowDown");
    expect(await size(bottom)).toBe(236);
    await page.setViewportSize({ width: 1100, height: 500 });
    await expect.poll(() => size(bottom)).toBeLessThan(236);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => size(bottom)).toBe(236);
    expect(await size(right)).toBe(446);
    expect(await size(left)).toBe(344);
    await bottom.dblclick();
    await expect.poll(() => size(bottom)).toBe(212);

    const tab = (name: string) => output.getByRole("tab", { name });
    await tab("Output").press("ArrowRight");
    await output.getByText("Checks · Test a panel").waitFor();
    expect(
      await tab("Checks").evaluate((el) => el === document.activeElement),
    ).toBeTrue();
    await output.getByRole("button", { name: "Maximize panel" }).click();
    expect(await output.boundingBox()).toEqual({
      x: 408,
      y: 48,
      width: 586,
      height: 824,
    });
    await output.getByRole("button", { name: "Restore panel size" }).click();
    await files.getByRole("button", { name: "Maximize panel" }).click();
    expect(await files.boundingBox()).toEqual({
      x: 408,
      y: 48,
      width: 1032,
      height: 824,
    });
    await files.getByRole("button", { name: "Restore panel size" }).click();
    expect(await editor.inputValue()).toBe("Draft kept across all layouts");
    await button("Review the release").click();
    await output.waitFor({ state: "hidden" });
    await files.waitFor({ state: "hidden" });
    await button("Test a panel").click();
    await files.waitFor();
    await output.getByText("Checks · Test a panel").waitFor();
    await page.keyboard.press("Control+j");
    await output.waitFor({ state: "hidden" });
    await page.keyboard.press("Control+Shift+b");
    await files.waitFor({ state: "hidden" });
    await page.keyboard.press("Control+j");
    await output.getByText("Checks · Test a panel").waitFor();
    await bottom.press("Home");
    expect(await size(bottom)).toBe(108);
    await page.reload();
    await main.waitFor();
    await installTools(page);
    await button("Toggle bottom panel").click();
    await expect.poll(() => size(bottom)).toBe(108);
    await bottom.press("Enter");
    await expect.poll(() => size(bottom)).toBe(212);
    await page.setViewportSize({ width: 390, height: 844 });
    await footer.waitFor({ state: "hidden" });
    await page
      .locator("[data-chat-composer] [data-chat-destination]")
      .waitFor();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(390);
    await button("Close bottom panel").click();
    const more = button("More chat actions");
    await more.click();
    await button("Toggle bottom panel").waitFor();
    await page.keyboard.press("Escape");
    await button("Toggle bottom panel").waitFor({ state: "hidden" });
    // A hidden overflow menu cannot own the shortcuts of the live workspace.
    await page.keyboard.press("Control+j");
    await output.waitFor();
    await page.keyboard.press("Control+j");
    await output.waitFor({ state: "hidden" });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 45000);
