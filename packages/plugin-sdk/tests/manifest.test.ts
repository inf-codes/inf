import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer, readPlugin } from "../build";

const plugins = join(import.meta.dir, "../../../plugins");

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
