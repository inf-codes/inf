import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../../..");
const official = "https://github.com/inf-codes/inf";
const github =
  /^https:\/\/github\.com\/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9][a-z0-9._-]{0,99})$/i;

test("the public directory maps unique plugin IDs to GitHub repositories only", async () => {
  const directory = await Bun.file(
    join(root, "plugins-marketplace/marketplace.json"),
  ).json();
  expect(Object.keys(directory)).toEqual(["plugins"]);
  expect(Array.isArray(directory.plugins)).toBe(true);
  const links = new Map<string, string>();
  for (const entry of directory.plugins) {
    expect(Object.keys(entry).sort()).toEqual(["id", "repository"]);
    const { id, repository } = entry;
    expect(id).toMatch(/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/);
    expect(id.length).toBeLessThanOrEqual(96);
    expect(links.has(id)).toBe(false);
    const match = github.exec(repository);
    if (!match || match[2].includes("..") || /\.git$/i.test(match[2]))
      throw Error(`Invalid repository for ${id}`);
    if (id.startsWith("inf.")) expect(repository).toBe(official);
    else expect(id.split(".")[0]).toBe(match[1].toLowerCase());
    links.set(id, repository);
  }
  const builtins = [];
  for (const folder of readdirSync(join(root, "plugins"))) {
    const file = Bun.file(join(root, "plugins", folder, "plugin.json"));
    if (!(await file.exists())) continue;
    const manifest = await file.json();
    expect(manifest.id).toBe(`inf.${folder}`);
    for (const key of [
      "name",
      "description",
      "author",
      "category",
      "icon",
      "usage",
    ])
      expect(manifest[key]).toMatch(/\S/);
    if (manifest.readme)
      expect(
        await Bun.file(join(root, "plugins", folder, manifest.readme)).exists(),
      ).toBe(true);
    builtins.push(manifest.id);
  }
  expect(
    [...links.keys()].filter((id) => id.startsWith("inf.")).sort(),
  ).toEqual(builtins.sort());
});
