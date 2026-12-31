import {
  type FileDiffProps,
  sourceFilename,
} from "@inf.codes/ui/agents/file-diff";
import type { Activity } from "@inf.codes/ui-runtime";

type Patch = { path?: string; body: string };

// Keep the filename as an inert display hint. Codex paths can be absolute
// even in old turns. Validate the components before keeping only the basename.
export function patchFilename(path?: string) {
  if (!path) return;
  const relative = /^[a-z]:[\\/]/i.test(path)
    ? path.slice(3).replaceAll("\\", "/")
    : path.replace(/^\//, "");
  return sourceFilename(relative);
}

export function patches(item: Activity): Patch[] {
  const body = item.detail ?? "";
  const paths = item.paths ?? [];
  if (!paths.length && body.startsWith("diff --git ")) {
    // A turn-level Git snapshot can include many files. Let FileDiff read
    // each name from its own headers and keep the disclosures independent.
    const files = body.split(/\n(?=diff --git )/);
    if (files.length <= 32) return files.map((body) => ({ body }));
    return [{ body }];
  }
  const title = /^(?:file changes|changes|diff)$/i.test(item.title)
    ? undefined
    : item.title;
  if (paths.length <= 1) {
    const path = paths[0] ?? title;
    return [
      {
        path,
        body:
          path && body.startsWith(path + "\n")
            ? body.slice(path.length + 1)
            : body === path
              ? ""
              : body,
      },
    ];
  }
  // The provider records each path on a separate line before its patch.
  const rows = body.split("\n");
  const offsets: number[] = [];
  let start = 0;
  for (const path of paths) {
    const line = rows.indexOf(path, start);
    if (line < 0) break;
    offsets.push(line);
    start = line + 1;
  }
  if (offsets[0] !== 0) return [{ body }];
  return offsets.map((offset, i) => ({
    path: paths[i],
    body: rows.slice(offset + 1, offsets[i + 1]).join("\n"),
  }));
}

export function patchContent(kind: string, body: string): FileDiffProps {
  if (
    kind.toLowerCase() === "diff" ||
    /^(?:@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@|diff --git |--- [^\n]+\n\+\+\+ )/.test(
      body,
    )
  )
    return { patch: body };
  // Legacy fileChange snapshots and tool output can be raw Markdown or
  // source. A leading "-" on a list item does not mean the line was deleted.
  return {
    lines: body
      .split("\n")
      .map((content, index) => ({ id: String(index), content })),
  };
}
