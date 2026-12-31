import type { FileDiffLine } from "@inf.codes/ui/agents/file-diff";
import type { Change, Target } from "./contract";

export function changeKind(status: string) {
  if (status === "??") return "New";
  if (/^(DD|AU|UD|UA|DU|AA|UU|U)$/.test(status)) return "Conflict";
  if (status.includes("D")) return "Deleted";
  if (status.includes("A")) return "Added";
  if (status.includes("R")) return "Renamed";
  if (status.includes("C")) return "Copied";
  if (status.includes("T")) return "Type changed";
  return "Modified";
}

export function statusLabel(status: string, local: boolean) {
  const kind = changeKind(status);
  if (
    !local ||
    kind === "Conflict" ||
    kind === "New" ||
    status.length !== 2 ||
    status[0] === " "
  )
    return kind;
  return `${kind} · ${status[1] === " " ? "staged" : "partial"}`;
}

export function tally(files: Change[]) {
  let added = 0;
  let removed = 0;
  let counted = 0;
  for (const file of files) {
    if (
      typeof file.additions !== "number" ||
      typeof file.deletions !== "number"
    )
      continue;
    counted++;
    added += file.additions;
    removed += file.deletions;
  }
  return { added, removed, counted, total: files.length };
}

export function fileType(path: string) {
  const name = path.split("/").at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1
    ? name.slice(dot).toLowerCase()
    : "No extension";
}

export const noFilters = {
  query: "",
  extension: "",
  kind: "",
  hideViewed: false,
  hideDeleted: false,
};

export function filtered(
  files: Change[],
  filters: typeof noFilters,
  viewed: ReadonlySet<string>,
) {
  const patterns = filters.query
    .toLowerCase()
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value && value !== "!");
  const include = patterns.filter((value) => !value.startsWith("!"));
  const exclude = patterns
    .filter((value) => value.startsWith("!"))
    .map((value) => value.slice(1));
  return files.filter(({ path, status }) => {
    const kind = changeKind(status);
    if (
      (filters.hideViewed && viewed.has(path)) ||
      (filters.hideDeleted && kind === "Deleted") ||
      (filters.kind && kind !== filters.kind) ||
      (filters.extension && fileType(path) !== filters.extension)
    )
      return false;
    const name = path.toLowerCase();
    return (
      (!include.length || include.some((term) => name.includes(term))) &&
      !exclude.some((term) => name.includes(term))
    );
  });
}

// Collapse only corresponding lines in the same contiguous replacement.
// Keep the original line numbers, source and IDs for annotation.
export function ignoreWhitespace(lines: FileDiffLine[]) {
  const result: FileDiffLine[] = [];
  for (let i = 0; i < lines.length; ) {
    if (lines[i].type !== "removed") {
      result.push(lines[i++]);
      continue;
    }
    const start = i;
    while (lines[i]?.type === "removed") i++;
    const middle = i;
    while (lines[i]?.type === "added") i++;
    const before = lines.slice(start, middle);
    const after = lines.slice(middle, i);
    const normalize = (line: FileDiffLine) => line.content.replace(/\s+/g, "");
    if (
      before.length === after.length &&
      before.every((line, n) => normalize(line) === normalize(after[n]))
    ) {
      result.push(
        ...after.map(
          (line, n): FileDiffLine => ({
            ...line,
            type: "context",
            oldLine: before[n].oldLine,
          }),
        ),
      );
    } else result.push(...before, ...after);
  }
  return result;
}

export function selectLine(
  lines: FileDiffLine[],
  selected: ReadonlySet<string>,
  id: string,
  anchor?: string,
) {
  const next = new Set(selected);
  const pos = lines.findIndex((line) => line.id === id);
  if (pos < 0 || lines[pos].metadata) return next;
  const from = lines.findIndex((line) => line.id === anchor);
  if (from < 0 && next.has(id)) next.delete(id);
  else {
    const start = from < 0 ? pos : Math.min(from, pos);
    for (const line of lines.slice(start, Math.max(pos, from) + 1)) {
      if (!line.metadata) next.add(line.id);
    }
  }
  return next;
}

export function lineLabel(line: FileDiffLine) {
  return line.type === "removed"
    ? `old line ${line.oldLine}`
    : `line ${line.newLine}`;
}

export function excerpt(
  path: string,
  target: Target,
  lines: FileDiffLine[],
  selected: ReadonlySet<string>,
) {
  const rows = lines.filter((line) => selected.has(line.id) && !line.metadata);
  if (!rows.length) return "";
  const source = target.commit
    ? `commit ${target.commit}`
    : target.base
      ? `${target.base}...HEAD`
      : "working tree";
  // A separate line reference for each row also describes non-contiguous
  // selections, deletions and ranges spanning several hunks unambiguously.
  const body = rows
    .map((line) => {
      const sign =
        line.type === "added" ? "+" : line.type === "removed" ? "-" : " ";
      const side = line.type === "removed" ? "old" : "new";
      return `${sign} ${side}:${line.newLine ?? line.oldLine} | ${line.content}`;
    })
    .join("\n");
  const fence = "`".repeat(
    Math.max(3, ...(body.match(/`+/g) ?? []).map((run) => run.length + 1)),
  );
  return `${JSON.stringify(path)} (${source})\n${fence}diff\n${body}\n${fence}`;
}
