import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer, readPlugin } from "../build";

const plugins = join(import.meta.dir, "../../../plugins");

test("native packages embed the plugin's pinned release without mutating its source", async () => {
  const dir = join(plugins, "computer-use");
  const { server } = await readPlugin(dir);
  const { manifest } = await buildServer(dir, server);
  const release = await Bun.file(join(dir, "driver-release.json")).json();
  expect(server.binaries["cua-driver"].install).toBe("driver-release.json");
  expect(manifest.binaries?.["cua-driver"].install).toEqual(release);
  for (const arch of ["x86_64", "aarch64"]) {
    for (const platform of [
      "apple-darwin",
      "pc-windows-msvc",
      "unknown-linux-gnu",
    ]) {
      const { files, executable, sha256, bytes } =
        release.targets[`${arch}-${platform}`];
      expect(files[executable]).toMatch(/^[a-f0-9]{64}$/);
      expect(sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(bytes).toBeGreaterThan(0);
    }
  }
  for (const install of [
    "../settings/plugin.json",
    "server.ts",
    "package.json",
  ]) {
    const invalid = structuredClone(server);
    invalid.binaries["cua-driver"].install = install;
    await expect(buildServer(dir, invalid)).rejects.toThrow();
  }
});

test("one source manifest gives each runtime its own entries and permissions", async () => {
  const dir = join(plugins, "inf-control");
  const input = await Bun.file(join(dir, "plugin.json")).json();
  const { server, view } = await readPlugin(dir);
  const identity = { id: input.id, version: input.version, name: input.name };
  expect(view).toMatchObject({
    ...identity,
    entries: { view: input.entries.view, style: input.entries.style },
    unified: true,
    permissions: input.viewPermissions,
    serverPermissions: input.permissions,
  });
  expect(view.entries).not.toHaveProperty("server");
  for (const field of ["methods", "jobs", "tool", "migrations", "binaries"])
    expect(view).not.toHaveProperty(field);
  const built = await buildServer(dir, server);
  expect(built.manifest).toMatchObject({
    ...identity,
    permissions: input.permissions,
    methods: input.methods,
  });
  expect(built.manifest.entries).toEqual({ server: "server.js" });
  expect(built.manifest.migrations?.length).toBeGreaterThan(0);
  expect(server.entries.server).toBe(input.entries.server);
  for (const field of [
    "requires",
    "viewPermissions",
    "serverPermissions",
    "unified",
  ])
    expect(built.manifest).not.toHaveProperty(field);
});

test("incomplete or forged combinations fail before signing", async () => {
  const folder = mkdtempSync(
    join(process.env.BB_THREAD_STORAGE ?? tmpdir(), "manifest-"),
  );
  const file = join(folder, "plugin.json");
  const valid = await Bun.file(join(plugins, "inf-control/plugin.json")).json();
  for (const change of [
    { viewPermissions: undefined },
    { viewPermissions: ["db.own", "db.own"] },
    { permissions: undefined },
    { entries: { ...valid.entries, style: undefined } },
    { entries: { server: "server.ts" } },
    { requires: { uiApi: "^2.0.0", slots: [] } },
    { serverPermissions: [] },
    { unified: false },
  ]) {
    await Bun.write(file, JSON.stringify({ ...valid, ...change }));
    await expect(readPlugin(folder)).rejects.toThrow();
  }
});

test("standalone packages keep their original manifest", async () => {
  for (const [folder, kind] of [
    ["chat-list", "view"],
    ["notes", "server"],
  ]) {
    const dir = join(plugins, folder);
    const manifest = await Bun.file(join(dir, "plugin.json")).json();
    expect(await readPlugin(dir)).toEqual(
      kind === "view" ? { view: manifest } : { server: manifest },
    );
  }
});

test("automatic turn hooks are private server declarations paired with a grant", async () => {
  const folder = mkdtempSync(
    join(process.env.BB_THREAD_STORAGE ?? tmpdir(), "turn-hooks-"),
  );
  const file = join(folder, "plugin.json");
  await Bun.write(join(folder, "server.ts"), "export default () => null");
  for (const [field, grant, name] of [
    ["context", "context.provide", "memory"],
    ["admission", "turns.admit", "concurrency-limit"],
    ["queuePolicy", "turns.schedule", "conversation"],
  ] as const) {
    const dir = join(plugins, name);
    const { server, view } = await readPlugin(dir);
    if (field === "queuePolicy") {
      expect(view).toBeUndefined();
    } else {
      expect(view).not.toHaveProperty(field);
      expect(view.permissions).not.toContain(grant);
    }
    const built = await buildServer(dir, server);
    expect(built.manifest[field]).toEqual(server[field]);
    const manifest = {
      id: "test.hook",
      version: "1.0.0",
      entries: { server: "server.ts" },
      methods: ["hook"],
      permissions: [grant],
      [field]: { method: "hook" },
    };
    for (const change of [
      { permissions: [] },
      { [field]: undefined },
      { [field]: null },
      { [field]: { method: "hook", unknown: true } },
      { entries: { view: "ui.tsx" } },
      { viewPermissions: [grant] },
      { methods: ["other"] },
      {
        permissions: ["context.provide", "turns.admit"],
        context: { method: "hook" },
        admission: { method: "hook" },
      },
      ...[
        "provider.run",
        "worker.check",
        "tool.run",
        "peer.handle",
        "not a method",
      ].map((method) => ({
        [field]: { method },
        methods: [method],
      })),
      ...(field === "context" || field === "queuePolicy"
        ? [{ provider: { id: manifest.id, name: "Test" } }]
        : []),
      {
        [field]: {
          method: "hook",
          selectedOnly: field === "context" ? "yes" : true,
        },
      },
      ...(field === "queuePolicy"
        ? [
            { optional: true },
            {
              permissions: [grant, "turns.admit"],
              admission: { method: "hook" },
            },
            {
              permissions: [grant, "context.provide"],
              context: { method: "hook" },
            },
          ]
        : []),
    ]) {
      await Bun.write(file, JSON.stringify({ ...manifest, ...change }));
      await expect(readPlugin(folder)).rejects.toThrow(
        /context|admission|turns.admit|queuePolicy|turns.schedule/i,
      );
      await expect(
        buildServer(folder, await Bun.file(file).json()),
      ).rejects.toThrow(
        /context|admission|turns.admit|queuePolicy|turns.schedule/i,
      );
    }
  }
});
