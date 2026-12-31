import { expect, test } from "bun:test";
import { Client, Registry } from "@inf.codes/ui-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { pluginId, type Report, readSettings } from "../client";
import view, { NetworkPanel } from "../ui";

const address = "ws://10.10.0.5:4567/v1/lan";
const status = { enabled: true, address };
const settings = "settings.pages/v1";
function panel(report?: Report, saving = false, failure = "") {
  return renderToStaticMarkup(
    createElement(NetworkPanel, {
      report,
      saving,
      failure,
      refreshing: false,
      device: "My computer",
      configure() {},
      refresh() {},
      openDevices() {},
    }),
  );
}

test("the settings page is available on desktop and remote clients", () => {
  const registry = new Registry("test.root");
  registry.register("inf.settings", (ui) => ui.navigation.defineArea(settings));
  registry.register(pluginId, view);
  for (const target of ["local:computer", "remote:computer"]) {
    const area = registry.historyFor(target).get(settings);
    expect(area.items).toMatchObject([
      { label: "Local Network", page: "inf.local-network/settings" },
    ]);
  }
});

test("an owner can inspect a fresh status, toggle LAN and find authenticated pairing", async () => {
  const calls: string[] = [];
  const client = new Client(async (method) => {
    calls.push(method);
    return method === "network.list"
      ? { configured: true, owner: true }
      : status;
  });
  const report = await readSettings(client, null);
  expect(calls).toEqual(["network.list", "plugin.call"]);
  expect(report).toEqual({ access: "owner", status });
  const html = panel(report);
  expect(html).toContain('role="switch" aria-checked="true"');
  expect(html).toContain("Refresh");
  expect(html).toContain(address);
  expect(html).not.toContain("href=");
  expect(html).toContain("Open Inf Devices");
  expect(html).toContain("Use local network");
  expect(html).toContain("seven emoji");
  expect(panel(report, true)).not.toContain(address);
  expect(
    panel({ access: "owner", status: { enabled: false, address: null } }),
  ).toContain('aria-checked="false"');
});

test("a paired phone reads the selected computer and cannot switch LAN", async () => {
  const calls: unknown[] = [];
  const client = new Client(async (method, params) => {
    calls.push([method, params]);
    return params.method === "state.snapshot" ? {} : status;
  }, true);
  await client.selectNode("desktop");
  const report = await readSettings(client, client.getSnapshot().selected);
  expect(calls.slice(1)).toEqual([
    [
      "network.call",
      {
        peer: "desktop",
        method: "plugin.call",
        params: { plugin: pluginId, method: "status", params: {} },
      },
    ],
  ]);
  const html = panel(report);
  expect(html).toContain(address);
  expect(html).toContain("Refresh");
  expect(html).not.toContain('role="switch"');
  expect(html).not.toContain("Open Inf Devices");
});

test("unconfigured and non-owner computers get setup guidance without touching LAN", async () => {
  for (const configured of [true, false]) {
    const client = new Client(async (method) => {
      expect(method).toBe("network.list");
      return { configured, owner: false };
    });
    const html = panel(await readSettings(client, null));
    expect(html).not.toContain('role="switch"');
    expect(html).toContain(
      configured ? "Only the computer" : "Open Inf Devices",
    );
  }
});

test("unavailable status keeps the off switch usable and read failures offer refresh", () => {
  const html = panel({
    access: "owner",
    status: { enabled: true, address: null, error: "Port in use" },
  });
  expect(html).toContain("Unavailable");
  expect(html).toContain("Port in use");
  expect(html).toContain('aria-checked="true"');
  expect(html).not.toContain("Open Inf Devices");
  const failed = panel(undefined, false, "Cannot reach the computer");
  expect(failed).toContain('role="alert"');
  expect(failed).toContain("Refresh");
  expect(failed).not.toContain('role="switch"');
});
