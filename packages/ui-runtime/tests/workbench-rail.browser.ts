import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

function sidebar(page: Page, home: string) {
  const rail = page.getByRole("navigation", { name: "Tools" });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const prefs = page.getByRole("dialog", { name: "Customize sidebar" });
  const customize = button("Customize sidebar");
  const order = () =>
    rail.locator("button:visible").evaluateAll((buttons) =>
      buttons
        .sort((a, b) => {
          const first = a.getBoundingClientRect();
          const last = b.getBoundingClientRect();
          return first.top - last.top || first.left - last.left;
        })
        .map((el) => el.ariaLabel),
    );
  const shot = async (label: string) => {
    if (!process.env.INF_UI_EVIDENCE) return;
    await page.screenshot({
      path: join(home, `workbench-rail-${label}.png`),
      animations: "disabled",
    });
    console.log(
      "Sidebar screenshot",
      join(home, `workbench-rail-${label}.png`),
    );
  };
  return { rail, button, prefs, customize, order, shot };
}

test("saved tool order, keyboard movement, recovery and plugin reload", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const core = start();
  try {
    await core.useEchoFixture();
    await core.open("Check sidebar");
    await core.call("views.enable", { id: "inf.agent-graph", enabled: true });
    const page = browser.pages()[0];
    const { rail, button, prefs, customize, order, shot } = sidebar(page, home);
    await connect(page, core.call);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const graph = button("Agent Graph");
    await graph.waitFor();
    const initial = await order();
    expect(initial.slice(-2)).toEqual(["Customize sidebar", "Settings"]);
    const rest = initial.filter((name) => name !== "Agent Graph");
    await graph.dragTo(button("Chats"));
    await expect.poll(order).toEqual(["Agent Graph", ...rest]);
    expect(await page.getByRole("main", { name: "Agent Graph" }).count()).toBe(
      0,
    );
    await graph.press("Alt+ArrowDown");
    await expect
      .poll(order)
      .toEqual(["Chats", "Agent Graph", ...rest.slice(1)]);
    expect(await graph.evaluate((el) => document.activeElement === el)).toBe(
      true,
    );
    await graph.press("Alt+ArrowUp");
    await graph.click({ button: "right" });
    await prefs.waitFor();
    await button("Hide Agent Graph").click();
    await button("Hide Devices").click();
    await shot("desktop");
    expect(await button("Chats is always visible").isDisabled()).toBe(true);
    expect(await button("Hide Settings").count()).toBe(0);
    await page.keyboard.press("Escape");
    await prefs.waitFor({ state: "hidden" });
    const visible = rest.filter((name) => name !== "Devices");
    await expect.poll(order).toEqual(visible);
    await page.reload();
    await expect.poll(order).toEqual(visible);
    await button("Plugins").click();
    await page.getByLabel("Search plugins").fill("Agent Graph");
    await button("Details for Agent Graph").click();
    const toggle = (action: string) =>
      page.getByRole("switch", {
        name: `${action} inf.agent-graph`,
        exact: true,
      });
    await toggle("Disable").click();
    await toggle("Enable").waitFor();
    await rail
      .locator('[aria-label="Agent Graph"]')
      .waitFor({ state: "detached" });
    const beforeMove = await order();
    const moved = beforeMove.indexOf("Automations");
    expect(moved).toBeGreaterThan(0);
    await button("Automations").press("Alt+ArrowUp");
    await expect
      .poll(async () => (await order())[moved - 1])
      .toBe("Automations");
    await toggle("Enable").click();
    await toggle("Disable").waitFor();
    await button("Close plugins").click();
    await rail
      .locator('[aria-label="Agent Graph"]')
      .waitFor({ state: "attached" });
    expect(await graph.isVisible()).toBe(false);
    await customize.click();
    await button("Show Agent Graph").click();
    await button("Show Devices").click();
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await order())[0]).toBe("Agent Graph");
    expect((await order()).indexOf("Automations")).toBeLessThan(
      (await order()).indexOf(beforeMove[moved - 1]),
    );
    await rail.click({ position: { x: 2, y: 380 }, button: "right" });
    await button("Restore defaults").click();
    await page.keyboard.press("Escape");
    await expect.poll(order).toEqual(initial);
    await button("Settings").click();
    await page.getByRole("main", { name: "Settings" }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 45000);

test("phone can reorder and restore shortcuts from the bottom bar", async () => {
  const { home, browser, page, errors, connect } = await mobileHarness();
  const core = start();
  try {
    await core.open("Phone shortcuts");
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "laptop", role: "node", online: true }],
        };
      if (method !== "network.call") throw Error(method);
      const call = params as { method: string; params: object };
      return core.call(call.method, call.params);
    });
    const { rail, button, prefs, customize, order, shot } = sidebar(page, home);
    await button("Settings").waitFor();
    expect(await button("Agent Graph").count()).toBe(0);
    await core.call("views.enable", { id: "inf.agent-graph", enabled: true });
    await button("Agent Graph").waitFor();
    expect(await rail.evaluate((el) => el.clientWidth === el.scrollWidth)).toBe(
      true,
    );
    await customize.tap();
    await prefs.waitFor();
    await button("Move Devices up").tap();
    await button("Hide Plugins").tap();
    await shot("phone");
    const bounds = await prefs.boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(0);
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(320);
    await customize.tap();
    await prefs.waitFor({ state: "hidden" });
    expect((await order()).slice(0, 2)).toEqual(["Devices", "Chats"]);
    expect(await button("Plugins").isVisible()).toBe(false);
    await customize.tap();
    await button("Show Plugins").tap();
    await customize.tap();
    await button("Plugins").waitFor();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 45000);
