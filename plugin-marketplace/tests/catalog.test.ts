import { expect, test } from "bun:test";
import { join } from "node:path";
import marketplace from "../marketplace.json";

test("the official catalog points to unique, bundled plugins and valid methods", async () => {
  const entries = new Map(
    marketplace.plugins.map((entry) => [entry.id, entry]),
  );
  expect(entries.size).toBe(marketplace.plugins.length);
  expect(marketplace.name).toBe("inf.codes");
  for (const plugin of entries.values()) {
    expect(plugin.source).toBe(`builtin:${plugin.id}`);
    expect(plugin.api).toBe(1);
    expect(plugin.id).toMatch(/^[a-z][a-z0-9-]{0,63}$/);
    expect(plugin.version).toMatch(/^\d+\.\d+\.\d+$/);
    for (const copy of [plugin, plugin.locales.en]) {
      expect(copy.title.trim()).not.toBe("");
      expect(copy.description.trim()).not.toBe("");
      expect(copy.category.trim()).not.toBe("");
      expect(copy.tags.length).toBeGreaterThan(0);
    }
    const path = join(import.meta.dir, "../../plugins", plugin.id);
    if (plugin.slot)
      expect(await Bun.file(join(path, "index.tsx")).exists()).toBe(true);
    if (plugin.methods.length > 0) {
      const file = plugin.id === "window" ? "desktop.rs" : "server.rs";
      expect(await Bun.file(join(path, file)).exists()).toBe(true);
    }
    for (const permission of plugin.calls) {
      const [target, method] = permission.split(".");
      expect(entries.get(target)?.methods).toContain(method);
    }
  }
});
