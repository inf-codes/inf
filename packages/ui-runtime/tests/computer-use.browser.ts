import { expect, test } from "bun:test";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";

const plugin = "inf.computer-use";
const binary = "cua-driver";

test("local settings install, check permissions, reconnect and select a custom file", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const label = (name: string) => page.getByText(name, { exact: true });
  const enabled = page.getByRole("switch", { name: "Enable Computer Use" });
  const changes: object[] = [];
  const requests: string[] = [];
  let version = 0;
  let path: string | null = null;
  let installError = true;
  let cached = false;
  const managed = `/home/fixture/${"a".repeat(64)}/cua-driver`;
  const sha256 = "a".repeat(64);
  let status: object = {
    platform: "macos",
    version: "0.91.1",
    ready: false,
    accessibility: false,
    screenRecording: false,
    host: "codes.inf.ade",
  };
  const panes: object[] = [];
  let picked: string | null = null;
  try {
    await connect(page, async (method, params) => {
      if (
        method === "binaries.list" &&
        "plugin" in params &&
        params.plugin === plugin
      ) {
        requests.push(method);
        return [
          {
            plugin,
            binary,
            configured: !!path,
            bindingRevision: version,
            path,
            install: {
              version: "0.91.1",
              target: "aarch64-apple-darwin",
              supported: true,
              bytes: 11_751_646,
              sha256,
              host: "github.com",
              managed: path === managed,
              cached,
            },
          },
        ];
      }
      if (method === "binaries.pick") return picked;
      if (method === "privacy.open") {
        panes.push(params);
        return null;
      }
      if (
        method === "binaries.install" ||
        method === "binaries.bind" ||
        method === "binaries.unbind"
      ) {
        changes.push(params);
        if (method === "binaries.install" && installError)
          throw Error("/private/never disclose");
        if (method === "binaries.install") cached = true;
        path =
          method === "binaries.install"
            ? managed
            : "path" in params
              ? String(params.path)
              : null;
        version++;
        return path
          ? { configured: true, bindingRevision: version, path, sha256 }
          : null;
      }
      if (
        method === "plugin.call" &&
        "plugin" in params &&
        params.plugin === plugin
      ) {
        requests.push(method);
        expect<object>(params).toEqual({ plugin, method: "check", params: {} });
        return status;
      }
      return core.call(method, params);
    });
    await button("Settings").click();
    expect(requests).toEqual([]);
    await button("Computer Use").click();
    await button("Install Cua Driver").click();
    await page.getByRole("alert").waitFor();
    expect(await page.getByRole("alert").textContent()).not.toContain(
      "/private",
    );
    installError = false;
    await button("Install Cua Driver").click();
    await label("System access").waitFor();
    expect(changes).toEqual(
      Array(2).fill({ plugin, binary, sha256, expectedRevision: 0 }),
    );
    await button("Open Accessibility settings").click();
    await button("Open Screen Recording settings").click();
    await expect.poll(() => panes.length).toBe(2);
    expect(panes).toEqual([
      { pane: "accessibility" },
      { pane: "screenRecording" },
    ]);
    status = {
      platform: "macos",
      ready: true,
      accessibility: true,
      screenRecording: true,
      version: "0.91.1",
    };
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.getByText("Ready", { exact: false }).first().waitFor();
    expect(await label("Granted").count()).toBe(2);
    await label("Driver file").click();
    await label(managed).waitFor();
    await page.setViewportSize({ width: 320, height: 680 });
    expect(
      await page
        .getByRole("main", { name: "Settings" })
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await button("Disconnect").click();
    await button("Reconnect").waitFor();
    expect(changes.at(-1)).toEqual({ plugin, binary, expectedRevision: 1 });
    expect(await label("System access").count()).toBe(0);
    await label("Use an existing driver").click();
    const input = page.getByRole("textbox", { name: "Executable path" });
    await input.fill("/usr/local/bin/cua-driver");
    await button("Browse…").click();
    expect(await input.inputValue()).toBe("/usr/local/bin/cua-driver");
    picked = "/Users/fixture/Applications/CuaDriver.app";
    await button("Browse…").click();
    await expect
      .poll(() => input.inputValue())
      .toBe(`${picked}/Contents/MacOS/cua-driver`);
    await button("Connect and check").click();
    await label("Custom executable").waitFor();
    expect(changes.at(-1)).toEqual({
      plugin,
      binary,
      expectedRevision: 2,
      path: `${picked}/Contents/MacOS/cua-driver`,
    });
    await button("Disconnect").click();
    status = { platform: "linux", display: "X11", atspi: false, ready: false };
    await button("Reconnect").click();
    await label("AT-SPI").waitFor();
    await label("X11").waitFor();
    expect(await label("Screen Recording").count()).toBe(0);
    expect(changes.at(-1)).toEqual({
      plugin,
      binary,
      sha256,
      expectedRevision: 4,
    });
    status = {
      platform: "windows",
      uia: true,
      postMessage: true,
      interactive: true,
      ready: true,
    };
    await button("Check again").click();
    await label("UI Automation").waitFor();
    await label("Window messages").waitFor();
    await enabled.click();
    await label("System access").waitFor({ state: "hidden" });
    expect(await enabled.isChecked()).toBe(false);
    await enabled.click();
    await label("UI Automation").waitFor();
    expect(changes).toHaveLength(6);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 45000);

test("computer use setup is hidden when controlling a peer", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const core = start();
  const page = browser.pages()[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const remote: string[] = [];
  try {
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
        remote.push(call.method);
        return core.call(call.method, call.params);
      }
      return core.call(method, params);
    });
    await button("Devices").click();
    await button("Use laptop").click();
    await button("Close settings").waitFor({ state: "hidden" });
    await button("Settings").click();
    await button("General").click();
    await page.getByRole("heading", { name: "laptop", exact: true }).waitFor();
    expect(await button("Computer Use").count()).toBe(0);
    expect(remote.some((method) => method.startsWith("binaries."))).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30000);
