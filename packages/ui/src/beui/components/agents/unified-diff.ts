import { codeLanguage, codeLines } from "./agent-code";

export type FileDiffLineType = "added" | "removed" | "context";

export interface FileDiffLine {
  id: string;
  type?: FileDiffLineType;
  oldLine?: number;
  newLine?: number;
  /** Source without the diff marker, or the complete metadata line. */
  content: string;
  metadata?: boolean;
}

export type DiffSection = {
  file?: string;
  lines: FileDiffLine[];
};

export type ParsedDiff = {
  sections: DiffSection[];
  additions: number;
  deletions: number;
  plain?: string;
};

// Provider paths and header paths are untrusted display hints.
export function sourceFilename(path: string) {
  if (
    !path.trim() ||
    path.length > 256 ||
    /[\\":?#%\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    return;
  return path.split("/").at(-1);
}

function filename(header: string) {
  return sourceFilename(
    header
      .split("\t", 1)[0]
      .trim()
      .replace(/^"([^"]+)"$/, "$1"),
  );
}

// Older calls may have no path or position and can move when history arrives.
// Only inspect the first file header, never the source lines of a hunk.
export function firstDiffFile(patch: string) {
  const preamble = patch.slice(0, 1024).split(/^@@ /m, 1)[0];
  const next = /^\+\+\+ (.+)$/m.exec(preamble)?.[1];
  if (next && next.split("\t", 1)[0].trim() !== "/dev/null")
    return filename(next);
  const previous = /^--- (.+)$/m.exec(preamble)?.[1];
  if (previous) return filename(previous);
}

export function sourceLanguage(file?: string) {
  if (file?.includes(".")) return codeLanguage(file.split(".").at(-1) ?? "");
}

// Keep the same bounds when a consumer already supplies structured lines.
export function structuredDiff(lines: FileDiffLine[]): ParsedDiff {
  let additions = 0;
  let deletions = 0;
  const body = lines
    .map((row) => {
      if (row.type === "added") {
        additions++;
        return `+${row.content}`;
      }
      if (row.type === "removed") {
        deletions++;
        return `-${row.content}`;
      }
      return row.metadata ? row.content : ` ${row.content}`;
    })
    .join("\n");
  return codeLines(body)
    ? { sections: [{ lines }], additions, deletions }
    : { sections: [], additions, deletions, plain: body };
}

export function parseDiff(patch: string): ParsedDiff {
  const body = patch.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  // Keep the summary and the exact copy payload even for a very dense patch.
  // Never create a motion component or a grammar invocation for every line of it.
  const rows = codeLines(body);
  const sections: DiffSection[] = [];
  let section: DiffSection = { lines: [] };
  let additions = 0;
  let deletions = 0;
  let old: number | undefined;
  let next: number | undefined;
  let oldLeft = 0;
  let newLeft = 0;
  let header = false;

  function begin() {
    if (section.lines.length) sections.push(section);
    section = { lines: [] };
    old = next = undefined;
    oldLeft = newLeft = 0;
    header = false;
  }

  function read(line: string, index: number) {
    const row: FileDiffLine = {
      id: String(index),
      content: line,
      type: "context",
    };
    const hunk =
      /^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@/.exec(line);
    if (line.startsWith("diff --git ")) {
      begin();
      const target = / (?:"(b\/[^"]+)"|b\/(.+))$/.exec(line);
      if (target) section.file = filename(target[1] ?? target[2]);
    } else if (hunk) {
      old = Number(hunk[1]);
      next = Number(hunk[3]);
      oldLeft = Number(hunk[2] ?? 1);
      newLeft = Number(hunk[4] ?? 1);
    } else if (oldLeft <= 0 && newLeft <= 0 && /^(?:---|\+\+\+)\s/.test(line)) {
      // Inside a hunk, "--- value" and "+++ value" can be actual source.
      if (old !== undefined || (header && line.startsWith("---"))) begin();
      const path = line.slice(4);
      if (path.split("\t", 1)[0].trim() !== "/dev/null") {
        section.file = filename(path);
      }
      header = true;
    } else if (/^[+ -]/.test(line)) {
      if (line[0] === "+") {
        row.type = "added";
        additions++;
      } else if (line[0] === "-") {
        row.type = "removed";
        deletions++;
      }
      row.content = line.slice(1);
      if (row.type !== "added" && old !== undefined) {
        row.oldLine = old++;
        oldLeft--;
      }
      if (row.type !== "removed" && next !== undefined) {
        row.newLine = next++;
        newLeft--;
      }
      if (rows) section.lines.push(row);
      return;
    }
    row.metadata = true;
    if (rows) section.lines.push(row);
  }

  if (rows) {
    for (const [index, row] of rows.entries()) read(row.content, index);
    if (section.lines.length) sections.push(section);
  } else {
    for (const match of body.matchAll(/^.+$/gm)) read(match[0], match.index);
  }
  return { sections, additions, deletions, plain: rows ? undefined : patch };
}
