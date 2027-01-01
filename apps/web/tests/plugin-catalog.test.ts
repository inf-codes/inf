import { expect, test } from "bun:test";
import { join } from "node:path";
import index from "../../../plugins-marketplace/official/index.json";
import { loadPlugins } from "../app/plugin-catalog";

const root = join(import.meta.dir, "..");

test("the public catalog shows each official release once at its published version", async () => {
  const { sha256 } = JSON.parse(index.payload);
  const { views, servers } = await Bun.file(
    join(root, "../../plugins-marketplace/official", `${sha256}.json`),
  ).json();
  const published = [];
  for (const raw of views) {
    const { payload } = JSON.parse(JSON.parse(raw).view ?? raw);
    const { id, version } = JSON.parse(payload).manifest;
    published.push([id, version]);
  }
  for (const { manifest } of servers)
    published.push([manifest.id, manifest.version]);

  const plugins = (await loadPlugins("en", root)).filter(({ id }) =>
    id.startsWith("inf."),
  );
  expect(plugins.map(({ id, version }) => [id, version]).sort()).toEqual(
    published.sort(),
  );
  expect(new Set(plugins.map(({ id }) => id)).size).toBe(plugins.length);
});

test("localized listings expose only public metadata and preserve availability", async () => {
  const en = await loadPlugins("en", root);
  const ru = await loadPlugins("ru", root);
  const entries = new Map(en.map((plugin) => [plugin.id, plugin]));
  expect(entries.get("inf.workbench")?.required).toBe(true);
  expect(entries.get("inf.github")?.required).toBe(false);
  expect(entries.get("inf.files")?.required).toBe(true);
  expect(entries.get("inf.computer-use")?.required).toBe(false);
  expect(entries.get("inf.provider-codex")?.required).toBe(false);
  expect(ru.find(({ id }) => id === "inf.github")?.description).toMatch(
    /[а-я]/i,
  );
  for (const plugin of ru) {
    if (!plugin.id.startsWith("inf.")) continue;
    const { id, name, category, version, icon, required } = plugin;
    expect(entries.get(id)).toEqual({
      id,
      name,
      category,
      version,
      icon,
      required,
      source: `https://github.com/inf-codes/inf/tree/main/plugins/${id.slice(4)}`,
      description: expect.stringMatching(/\S/),
    });
  }
});
