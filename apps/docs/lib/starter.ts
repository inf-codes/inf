import { zipSync } from "fflate";

// Package only the example files embedded in the tutorial. A local build,
// developer config or unrelated files must never enter the archive.
export async function createArchive(
  read: (name: string) => Promise<Uint8Array>,
) {
  const entries = await Promise.all(
    ["plugin.json", "server.ts", "ui.tsx", "style.css"].map(async (name) => {
      return [`scratchpad/${name}`, await read(name)] as const;
    }),
  );
  return zipSync(Object.fromEntries(entries), { mtime: new Date(2000, 0, 1) });
}
