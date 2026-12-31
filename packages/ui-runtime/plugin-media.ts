import { readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import type { PluginMetadata } from "./src/client";

const plugins = join(import.meta.dir, "../../plugins");
const shared = join(import.meta.dir, "../../apps/web/app/assets");

// Only the images referenced by the checkout's manifests enter the offline
// gallery. Multiple views can use the same file without shipping it twice.
export async function pluginMedia() {
  const glyphs: Record<string, unknown> = {};
  const images: Record<string, string> = {};
  const files: Record<string, string> = {};
  const folders = readdirSync(plugins, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const folder of folders) {
    const directory = join(plugins, folder);
    const file = Bun.file(join(directory, "plugin.json"));
    if (!(await file.exists())) continue;
    const { id, icon, screenshots }: PluginMetadata & { id: string } =
      await file.json();
    const paths = Array.isArray(screenshots)
      ? [...screenshots]
      : Object.values(screenshots ?? {}).flat();
    if (icon?.startsWith("ph:")) {
      if (!/^ph:[a-z0-9-]+$/.test(icon)) throw Error(`Invalid icon for ${id}`);
      const path = Bun.resolveSync(
        `@iconify-icons/ph/${icon.slice(3)}`,
        join(import.meta.dir, "../ui"),
      );
      glyphs[icon] = (await import(path)).default;
    } else if (icon) paths.push(icon);
    for (const path of paths) {
      if (
        !/\.(?:png|webp|jpe?g|svg|gif|avif)$/i.test(path) ||
        !path.split("/").every((part) => /^[\w-][\w. -]*$/.test(part))
      ) {
        throw Error(`Invalid image path for ${id}`);
      }
      const local = await Bun.file(join(directory, path)).exists();
      const root = local ? directory : shared;
      const actual = realpathSync(join(root, path));
      if (!actual.startsWith(realpathSync(root) + sep))
        throw Error(`Image outside asset directory for ${id}`);
      const key = `${local ? id : ""}/${path}`;
      files[`${id}/${path}`] = key;
      if (!images[key]) {
        const image = Bun.file(actual);
        images[key] =
          `data:${image.type};base64,${Buffer.from(await image.bytes()).toString("base64")}`;
      }
    }
  }
  return { glyphs, images, files };
}
