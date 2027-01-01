import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import type { AppUpdate, AppUpdateAction } from "../src/app-updates";
import { mobileHarness } from "./mobile-harness";

test("phone update commands stay on the device, with Android permission and iOS build information", async () => {
  const { home, browser, page, errors, connect } = await mobileHarness();
  const core = start();
  const commands: AppUpdateAction[] = [];
  const remote: string[] = [];
  let online = true;
  const version = "1.1.0";
  const android = {
    platform: "android",
    current: "1.0.0",
    automatic: false,
    ready: null,
  } as const;
  let state: AppUpdate | null = null;
  const show = async (value: AppUpdate) => {
    state = value;
    await page.evaluate(() => window.dispatchEvent(new Event("inf:updates")));
  };
  const shot = (name: string) =>
    process.env.INF_UI_EVIDENCE &&
    page.screenshot({
      path: join(home, `${name}.png`),
      animations: "disabled",
    });
  try {
    if (process.env.INF_UI_EVIDENCE)
      console.log("Phone update screenshots", home);
    await core.open("On laptop");
    await page.setViewportSize({ width: 320, height: 680 });
    await connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "laptop", role: "node", online }],
        };
      if (method === "updates.info") return state;
      if (method === "updates.action") {
        const command = params as AppUpdateAction;
        commands.push(command);
        if (
          command.operation === "automatic" &&
          state &&
          state.enabled !== false
        )
          state = { ...state, automatic: command.enabled };
        return state;
      }
      if (method !== "network.call") throw Error(method);
      const call = params as { method: string; params: object };
      remote.push(call.method);
      return core.call(call.method, call.params);
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const panel = page.getByRole("region", { name: "App updates" });
    const fits = async () => {
      expect(
        await panel.evaluate((el) => {
          const { left, right } = el.getBoundingClientRect();
          return Array.from(el.querySelectorAll("button,label,h4,p")).every(
            (row) => {
              const box = row.getBoundingClientRect();
              return (
                box.left >= left - 1 &&
                box.right <= right + 1 &&
                box.right <= innerWidth
              );
            },
          );
        }),
      ).toBe(true);
      expect(
        await page
          .getByRole("navigation", { name: "Tools" })
          .evaluate((bar) => bar.scrollWidth <= bar.clientWidth),
      ).toBe(true);
    };
    await button("Settings").tap();
    await page.getByLabel("Settings section").tap();
    await page.getByRole("option", { name: "General", exact: true }).tap();
    await page.getByRole("heading", { name: "laptop", exact: true }).waitFor();
    expect(await panel.count()).toBe(0);
    await show({ ...android, status: "current", automatic: true });
    await panel.getByText("This phone", { exact: true }).waitFor();
    const auto = panel.getByRole("switch", { name: /unmetered networks/ });
    await auto.tap();
    await expect.poll(() => auto.isChecked()).toBe(false);
    const key = "inf.codes.automatic-updates";
    const preferences = () => core.plugin("inf.preferences", "read");
    await expect
      .poll(preferences)
      .toMatchObject({ values: { [key]: "false" } });
    for (const enabled of [true, false]) {
      await core.plugin("inf.preferences", "patch", {
        expectedRevision: (await preferences()).revision,
        changes: { [key]: String(enabled) },
      });
      await expect
        .poll(() => auto.isChecked(), { timeout: 8000 })
        .toBe(enabled);
    }
    await button("Check for updates").tap();
    await show({
      ...android,
      status: "available",
      available: version,
      size: 63.5 * 1024 * 1024,
    });
    await panel.getByText("Version 1.1.0 is available").waitFor();
    await fits();
    await shot("android-available");
    await button("Download (64 MB)").tap();
    await show({ ...android, status: "progress", percent: 45 });
    await panel.getByText(/45%/).waitFor();
    expect(await panel.getByRole("progressbar").getAttribute("value")).toBe(
      "45",
    );
    expect(await button("Check for updates").isDisabled()).toBe(true);
    await show({ ...android, status: "signatureFailed" });
    await panel.getByText(/Installation blocked/).waitFor();
    expect(await button("Install").count()).toBe(0);
    await show({ ...android, status: "ready", ready: version });
    await button("Install").waitFor();
    await button("Close settings").tap();
    await button("Settings").tap();
    await button("Install").waitFor();
    await page.setViewportSize({ width: 390, height: 790 });
    await button("Close settings").tap();
    await button("Version 1.1.0 is ready to install").tap();
    await button("Install").waitFor();
    expect(await panel.getByRole("link").getAttribute("href")).toBe(
      "https://github.com/inf-codes/inf/releases/tag/v1.1.0",
    );
    await page.setViewportSize({ width: 320, height: 680 });
    await button("Install").tap();
    await show({ ...android, status: "permission", ready: version });
    const settings = button("Open Android settings");
    await settings.waitFor();
    await fits();
    await shot("android-permission");
    await settings.tap();
    await show({ ...android, status: "ready", ready: version });
    await button("Install").tap();
    expect(commands).toEqual([
      { operation: "automatic", enabled: false },
      { operation: "automatic", enabled: true },
      { operation: "automatic", enabled: false },
      { operation: "check" },
      { operation: "download", version },
      { operation: "install", version },
      { operation: "settings", version },
      { operation: "install", version },
    ]);
    await show({
      platform: "ios",
      current: "1.2.0",
      build: "226",
      enabled: false,
    });
    await panel.getByText("inf.codes 1.2.0 (226)").waitFor();
    await panel.getByText(/TestFlight/).waitFor();
    expect(await panel.getByRole("button").count()).toBe(0);
    expect(await panel.getByRole("switch").count()).toBe(0);
    await fits();
    await shot("ios-version");
    // Paired phones keep their local controls while the computer is offline.
    online = false;
    state = { ...android, status: "idle" };
    await page.reload();
    await page.getByText("Connecting to your computer…").waitFor();
    expect(await button("Close devices").count()).toBe(0);
    await button("Settings").tap();
    await page.getByLabel("Settings section").tap();
    await page.getByRole("option", { name: "General", exact: true }).tap();
    await button("Check for updates").tap();
    expect(commands.at(-1)).toEqual({ operation: "check" });
    expect(
      await page.getByRole("heading", { name: "laptop", exact: true }).count(),
    ).toBe(0);
    expect(remote.some((method) => method.startsWith("updates."))).toBe(false);
    expect(errors).toEqual([]);
  } catch (error) {
    await shot("phone-error");
    throw error;
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
