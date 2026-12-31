import { readdirSync } from "node:fs";
import { join } from "node:path";

// Assemble only built server entries from this checkout. Never execute a plugin in Bun.
const root = join(import.meta.dir, "..");
const catalog = [];
for (const folder of readdirSync(join(root, "plugins"), {
  withFileTypes: true,
})) {
  if (!folder.isDirectory()) continue;
  const dir = join(root, "plugins", folder.name);
  const input = Bun.file(join(dir, "plugin.json"));
  if (!(await input.exists()) || !(await input.json()).entries.server) continue;
  const manifest = await Bun.file(join(dir, "dist/plugin.json")).json();
  const source = await Bun.file(join(dir, "dist/server.js")).text();
  catalog.push({ manifest, source });
}
catalog.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
await Bun.write(
  join(root, "apps/desktop/dist/plugins.json"),
  JSON.stringify(catalog),
);
