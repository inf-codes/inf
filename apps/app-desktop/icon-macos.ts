import { resolve } from "node:path";
import { $ } from "bun";

// Keep the supplied 320×320 artwork intact. A 400-unit macOS canvas
// gives the tile the same 64/80 footprint as adjacent Dock icons.
const root = resolve(import.meta.dir, "../..");
const art = await Bun.file(
  `${root}/packages/ui/brand/inf-pixel-icon.svg`,
).text();
const output = `${root}/target/macos-icons`;
const source = `${output}/dock.svg`;
await Bun.write(
  source,
  `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="-40 -40 400 400">
  ${art}
</svg>`,
);
await $`bun run tauri icon ${source} --output ${output}`.cwd(import.meta.dir);
await Bun.write(
  `${import.meta.dir}/src-tauri/icons/icon.icns`,
  Bun.file(`${output}/icon.icns`),
);
