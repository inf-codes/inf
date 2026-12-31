import { expect, test } from "bun:test";
import { parseDiff } from "@inf.codes/ui/agents/file-diff";
import { targetFromKey, targetKey } from "../contract";
import {
  changeKind,
  excerpt,
  fileType,
  filtered,
  ignoreWhitespace,
  lineLabel,
  noFilters,
  selectLine,
  statusLabel,
  tally,
} from "../review";

const files = [
  { path: "src/index.ts", status: "M ", additions: 8, deletions: 2 },
  { path: "src/index.test.TS", status: "??" },
  { path: "src/note.txt", status: " D", additions: 0, deletions: 3 },
  { path: "README", status: "MM" },
];

test("local, branch and commit selections have independent identities", () => {
  for (const target of [
    {},
    { base: "main" },
    { base: "feature/group" },
    { commit: "a".repeat(64) },
  ]) {
    expect(targetFromKey(targetKey(target))).toEqual(target);
  }
  expect(targetKey({ base: "a".repeat(40) })).not.toBe(
    targetKey({ commit: "a".repeat(40) }),
  );
});

test("porcelain statuses retain their stage and conflict distinctions", () => {
  expect(statusLabel("M ", true)).toBe("Modified · staged");
  expect(statusLabel(" M", true)).toBe("Modified");
  expect(statusLabel("MM", true)).toBe("Modified · partial");
  expect(statusLabel("A ", true)).toBe("Added · staged");
  expect(statusLabel("??", true)).toBe("New");
  expect(statusLabel("D", false)).toBe("Deleted");
  for (const code of ["DD", "AU", "UD", "UA", "DU", "AA", "UU"])
    expect(changeKind(code)).toBe("Conflict");
  expect(tally(files)).toEqual({ added: 8, removed: 5, counted: 2, total: 4 });
});

test("path filters combine alternatives, exclusions, type, deletion and verified Viewed marks", () => {
  const viewed = new Set(["src/index.ts"]);
  expect(fileType(".example")).toBe("No extension");
  expect(
    filtered(
      files,
      { ...noFilters, query: "SRC/,readme,!test", hideDeleted: true },
      viewed,
    ),
  ).toEqual([files[0], files[3]]);
  expect(
    filtered(
      files,
      { ...noFilters, extension: ".ts", hideViewed: true },
      viewed,
    ),
  ).toEqual([files[1]]);
  expect(filtered(files, { ...noFilters, kind: "New" }, viewed)).toEqual([
    files[1],
  ]);
  expect(filtered(files, { ...noFilters, query: "!src" }, viewed)).toEqual([
    files[3],
  ]);
  expect(
    filtered(files, { ...noFilters, query: "!src", extension: ".ts" }, viewed),
  ).toEqual([]);
});

const patch = [
  "@@ -7,3 +7,3 @@",
  "-const a = 1;",
  "+const a=1;",
  " keep",
  "--- actual source",
  "+++ actual source",
  "@@ -25 +25 @@",
  "-previous",
  "+```",
  "\\ No newline at end of file",
].join("\n");
const rows = parseDiff(patch).sections.flatMap((section) => section.lines);

test("whitespace folding preserves coordinates and does not confuse header-like source with metadata", () => {
  const folded = ignoreWhitespace(rows);
  expect(folded).toHaveLength(rows.length - 1);
  expect(folded[1]).toMatchObject({
    type: "context",
    oldLine: 7,
    newLine: 7,
    content: "const a=1;",
  });
  expect(rows[1].type).toBe("removed");
  expect(folded[3]).toMatchObject({
    type: "removed",
    oldLine: 9,
    content: "-- actual source",
  });
  expect(folded[4]).toMatchObject({
    type: "added",
    newLine: 9,
    content: "++ actual source",
  });
  expect(lineLabel(folded[3])).toBe("old line 9");
  expect(lineLabel(folded[4])).toBe("line 9");
});

test("reverse range selection skips metadata and produces a safely fenced, ordered draft excerpt", () => {
  let selected = selectLine(rows, new Set(), rows[8].id);
  selected = selectLine(rows, selected, rows[4].id, rows[8].id);
  expect(selected.size).toBe(4);
  expect(selected.has(rows[6].id)).toBe(false);
  const text = excerpt("a.ts", { base: "main" }, rows, selected);
  expect(text).toEqual(
    [
      '"a.ts" (main...HEAD)',
      "````diff",
      "- old:9 | -- actual source",
      "+ new:9 | ++ actual source",
      "- old:25 | previous",
      "+ new:25 | ```",
      "````",
    ].join("\n"),
  );
  expect(selectLine(rows, selected, rows[8].id).size).toBe(3);
  expect(selectLine(rows, selected, rows[0].id)).toEqual(selected);
  expect(excerpt("a.ts", {}, rows, new Set())).toBe("");
});
