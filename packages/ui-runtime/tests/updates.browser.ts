import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

test("the desktop checks and confirms updates locally even while using another computer", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  const calls: string[] = [];
  const shot = (name: string) =>
    process.env.INF_UI_EVIDENCE &&
    page.screenshot({
      path: join(home, `${name}.png`),
      animations: "disabled",
    });
  try {
    if (process.env.INF_UI_EVIDENCE)
      console.log("Desktop update screenshots", home);
    await page.clock.install();
    await page.addInitScript(() => {
      document.addEventListener(
        "DOMContentLoaded",
        () => {
          const bridge = window.__TAURI__?.core;
          if (!bridge) throw Error("Missing test transport");
          const call = bridge.invoke;
          const data = document.body.dataset;
          bridge.Channel = class {
            constructor(public onmessage: (n: number | null) => void) {}
          };
          bridge.invoke = async (command, args) => {
            if (command === "desktop_update_info")
              return {
                current: "1.0.0",
                ready: null,
                enabled: !localStorage.getItem("disabled"),
              };
            if (command === "check_desktop_update") {
              const count = Number(data.checks ?? 0) + 1;
              data.checks = String(count);
              if (count === 1) throw "check";
              if (count === 2) return null;
              if (count === 3) throw "signature";
              const channel = (
                args as { onProgress: { onmessage(n: number | null): void } }
              ).onProgress;
              channel.onmessage(null);
              channel.onmessage(42);
              await new Promise((resolve) =>
                window.addEventListener("finish", resolve, { once: true }),
              );
              channel.onmessage(100);
              return "1.1.0";
            }
            if (command === "install_desktop_update") {
              const count = Number(data.installs ?? 0) + 1;
              data.installs = String(count);
              data.installArgs = JSON.stringify(args);
              if (count === 2) throw "install";
              // Return normally, as when the user chooses Later in Tauri.
              return;
            }
            return call(command, args);
          };
        },
        { capture: true },
      );
    });
    await core.open("Local");
    await connect(page, async (method, params) => {
      if (method === "network.list")
        return {
          configured: true,
          deviceId: "desktop",
          peers: [{ deviceId: "laptop", role: "node", online: true }],
        };
      if (method === "network.call") {
        const call = params as { method: string; params: object };
        calls.push(call.method);
        return core.call(call.method, call.params);
      }
      calls.push(method);
      return core.call(method, params);
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const open = async () => {
      await button("Settings").click();
      await button("General").click();
    };
    const panel = page.getByRole("region", { name: "App updates" });
    const check = panel.getByRole("button", { name: "Check for updates" });
    const auto = panel.getByRole("switch", {
      name: "Download updates automatically",
    });
    const count = (name: string) =>
      page.locator("body").getAttribute(`data-${name}`);
    await button("Devices").click();
    await button("Use laptop").click();
    // Settings navigation is scoped to the node. Wait for the remote
    // snapshot to replace the local Devices page before opening it again.
    await button("Close settings").waitFor({ state: "hidden" });
    await open();
    await page.getByRole("heading", { name: "laptop", exact: true }).waitFor();
    await panel.getByText("inf.codes 1.0.0").waitFor();
    await panel.getByText("This computer", { exact: true }).waitFor();
    await panel.getByText(/check for updates. Try again/).waitFor();
    expect(await auto.isChecked()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await panel.getByText(/up to date/).waitFor();
    await page.clock.fastForward(6 * 60 * 60 * 1000);
    await panel.getByText(/Installation blocked/).waitFor();
    expect(await count("installs")).toBeNull();
    await check.click();
    await panel.getByText(/42%/).waitFor();
    expect(await check.isDisabled()).toBe(true);
    await shot("desktop-progress");
    await page.clock.fastForward(6 * 60 * 60 * 1000);
    expect(await count("checks")).toBe("4");
    await button("Close settings").click();
    await page.evaluate(() => window.dispatchEvent(new Event("finish")));
    const indicator = button("Version 1.1.0 is ready to install");
    await indicator.waitFor();
    expect(await count("installs")).toBeNull();
    await indicator.click();
    expect(await count("installs")).toBe("1");
    expect(JSON.parse((await count("install-args")) ?? "{}")).toEqual({
      version: "1.1.0",
      locale: await page.evaluate(() =>
        navigator.language.startsWith("ru") ? "ru" : "en",
      ),
    });
    await open();
    const install = panel.getByRole("button", { name: "Install and restart" });
    expect(await panel.getByRole("link").getAttribute("href")).toBe(
      "https://github.com/inf-codes/inf/releases/tag/v1.1.0",
    );
    await install.click();
    await panel.getByText(/installation permissions/).waitFor();
    await install.click();
    await panel.getByText(/ready to install/).waitFor();
    expect(await count("installs")).toBe("3");
    await shot("desktop-ready");
    await auto.click();
    expect(await auto.isChecked()).toBe(false);
    await page.reload();
    await open();
    expect(await auto.isChecked()).toBe(false);
    await page.clock.fastForward(6 * 60 * 60 * 1000);
    expect(await count("checks")).toBeNull();
    await check.click();
    await panel.getByText(/check for updates. Try again/).waitFor();
    await auto.click();
    await panel.getByText(/up to date/).waitFor();
    expect(await count("checks")).toBe("2");
    await page.evaluate(() => localStorage.setItem("disabled", "true"));
    await page.reload();
    await open();
    await panel.getByText(/unavailable in this build/).waitFor();
    expect(await check.count()).toBe(0);
    expect(await auto.count()).toBe(0);
    expect(await count("checks")).toBeNull();
    expect(calls.some((method) => method.startsWith("updates."))).toBe(false);
    expect(errors).toEqual([]);
  } catch (error) {
    await shot("desktop-error");
    throw error;
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
