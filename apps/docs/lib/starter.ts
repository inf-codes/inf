import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { zipSync } from "fflate";

// Only these files enter a download. Never enumerate a directory or resolve a
// filename from a request, even when building a static route.
export const sources = {
  scratchpad: {
    "plugin.json": "scratchpad/plugin.json",
    "server.ts": "scratchpad/server.ts",
    "ui.tsx": "scratchpad/ui.tsx",
    "style.css": "scratchpad/style.css",
  },
  pinned: {
    "plugin.json": "recipes/manifests/pinned.json",
    "ui.tsx": "recipes/view.tsx",
  },
  reader: {
    "plugin.json": "recipes/manifests/reader.json",
    "ui.tsx": "recipes/page.tsx",
  },
  quote: {
    "plugin.json": "recipes/manifests/quote.json",
    "ui.tsx": "recipes/quote.tsx",
  },
  overview: {
    "plugin.json": "recipes/manifests/overview.json",
    "ui.tsx": "recipes/panel.tsx",
  },
  titles: {
    "plugin.json": "recipes/manifests/titles.json",
    "ui.tsx": "recipes/titles-view.tsx",
    "server.ts": "recipes/titles.ts",
  },
  notes: {
    "plugin.json": "recipes/manifests/notes.json",
    "ui.tsx": "recipes/notes-view.tsx",
    "server.ts": "recipes/notes.ts",
    "migrations.ts": "recipes/migrations.ts",
    "style.css": "scratchpad/style.css",
  },
} as const;

export type Example = keyof typeof sources;

export async function createArchive(example: Example, directory: string) {
  const entries = await Promise.all(
    Object.entries(sources[example]).map(async ([name, path]) => {
      return [
        `${example}/${name}`,
        await readFile(join(directory, path)),
      ] as const;
    }),
  );
  return zipSync(Object.fromEntries(entries), { mtime: new Date(2000, 0, 1) });
}

export async function download(example: Example) {
  const zip = await createArchive(example, join(process.cwd(), "examples"));
  return new Response(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${example}.zip"`,
    },
  });
}
