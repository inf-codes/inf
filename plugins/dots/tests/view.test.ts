import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { Registry } from "@inf.codes/ui-runtime";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import { provision } from "../gateway/pin";
import manifest from "../plugin.json";
import view from "../ui";

test("the desktop plugin builder resolves both Dots server entries", async () => {
  const dir = resolve(import.meta.dir, "..");
  const { server } = await readPlugin(dir);
  for (const entry of [
    server,
    provision("https://gateway.example.org/v1/dots"),
  ]) {
    const built = await buildServer(dir, entry);
    expect(built.manifest.id).toBe(manifest.id);
    expect(built.manifest.methods.includes("connector")).toBe(entry === server);
    expect(built.source.length).toBeGreaterThan(0);
  }
  expect(manifest.viewPermissions).toContain("rpc:inf.dots/connector");
  expect(manifest.permissions).toContain("companion.store:dots/mcp");
});

test("the optional settings page registers and unloads for local and paired computers", () => {
  const area = "settings.pages/v1";
  const page = "inf.dots/settings";
  const ui = new Registry("inf.workbench");
  ui.register("inf.settings", ({ navigation }) => navigation.defineArea(area));
  ui.register(manifest.id, view);
  expect(ui.get("workbench.overlay/v1")).toHaveLength(1);
  for (const node of ["local:desktop", "remote:paired"]) {
    const history = ui.historyFor(node);
    expect(history.canOpen(area, page)).toBe(true);
    expect(history.get(area).items).toMatchObject([
      { label: "Dots", page, legacyOverlay: false },
    ]);
    history.open(area, page, {});
    ui.setEnabled(manifest.id, false);
    expect(history.get(area).routes).toEqual([]);
    expect(history.canOpen(area, page)).toBe(false);
    ui.setEnabled(manifest.id, true);
  }
});

test("Inf 1.3.0 can replace the settings-only Dots view and revoke its overlay", () => {
  const area = "settings.pages/v1";
  const registry = new Registry("inf.workbench");
  registry.register("inf.settings", ({ navigation }) =>
    navigation.defineArea(area),
  );
  registry.register(manifest.id, ({ pages, navigation }) => {
    const page = pages.register({ area, id: "settings", render: () => null });
    navigation.add(area, { id: "settings", page, label: "Dots" });
  });
  const history = registry.historyFor("remote:desktop");
  const rollback = registry.replace(manifest.id, ({ i18n: _, ...legacy }) =>
    view(legacy as Parameters<typeof view>[0]),
  );
  expect(registry.get("workbench.overlay/v1")).toHaveLength(0);
  expect(history.get(area).items).toMatchObject([
    { page: "inf.dots/settings", legacyOverlay: true },
  ]);
  registry.setEnabled(manifest.id, false);
  expect(history.get(area).items).toHaveLength(0);
  registry.setEnabled(manifest.id, true);
  rollback();
  expect(history.get(area).items[0].legacyOverlay).toBeUndefined();
});

test("the overlay has specific Inf actions without provider or shell access", () => {
  expect(manifest.optional).toBe(true);
  expect("provider" in manifest).toBe(false);
  expect(manifest.permissions).not.toContain("provider.run");
  expect(manifest.requires.slots).toEqual([
    "settings.pages/v1",
    "workbench.overlay/v1",
  ]);
  expect(
    manifest.viewPermissions.filter((p) => p.startsWith("rpc:inf.dots/")),
  ).toEqual(
    [
      "status",
      "authorize",
      "refresh",
      "configure",
      "history",
      "message",
      "voice",
      "connector",
    ].map((method) => `rpc:inf.dots/${method}`),
  );
  expect(manifest.viewPermissions).toContain("rpc:inf.projects/chat");
  expect(manifest.viewPermissions).not.toContain(
    "rpc:inf.conversation/respond",
  );
  expect(
    manifest.viewPermissions.some((p) =>
      /^(?:process|secrets|binaries)\./.test(p),
    ),
  ).toBe(false);
  expect(manifest.methods).toEqual(Object.keys(manifest.schemas));
});
