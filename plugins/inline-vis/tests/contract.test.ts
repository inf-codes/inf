import { expect, test } from "bun:test";
import { fileFormat, maxBytes, parsePreview, previewText } from "../contract";
import { localStyle } from "../frame";

test("the two reply forms are disjoint and attributes are literal", () => {
  expect(parsePreview({ html: "<h1>A</h1>" })).toEqual({
    kind: "inline",
    html: "<h1>A</h1>",
  });
  expect(
    parsePreview({ directive: '::inline-vis{file="charts/a b.HTM"}' }),
  ).toEqual({
    kind: "workspace",
    format: "html",
    file: "charts/a b.HTM",
  });
  for (const height of [80, 480, 2000]) {
    expect(
      parsePreview({
        directive: `::inline-vis{height="${height}" source="workspace" file="docs/Данные.Markdown"}`,
      }),
    ).toEqual({
      kind: "workspace",
      format: "markdown",
      file: "docs/Данные.Markdown",
      height,
    });
  }
  for (const data of [
    null,
    {},
    [],
    { html: " " },
    { html: 11 },
    { html: "hello", directive: "x" },
    { html: "abc", chatId: "forged" },
    ...[
      "",
      'file="a.md"file="b.md"',
      'file="a.md" source="thread-storage"',
      'file="a.md" host="x"',
      'file="a.md" workspaceId="other"',
      'file="a.md" file="b.md"',
      'source="workspace"',
      'file="a.md" height="90" height="91"',
      'file="a.md" trailing',
      ...[
        "",
        "0",
        "79",
        "-90",
        "900px",
        "100.5",
        "1e2",
        "2001",
        "Infinity",
      ].map((height) => `file="a.md" height="${height}"`),
    ].map((attrs) => ({ directive: `::inline-vis{${attrs}}` })),
    { directive: '::inline-vis{file="test.md"}\nmore' },
  ])
    expect(parsePreview(data).kind).toBe("error");
});

test("paths are portable, confined and unambiguous", () => {
  for (const value of [
    "",
    null,
    "html",
    "x.js",
    "x.md.js",
    "x.md#part",
    "a.md?version=1",
    "/x.md",
    "C:\\evil.md",
    "\\\\server\\demo.html",
    "file:///tmp/x.html",
    "https://example.invalid/a.md",
    "inf://open/a.md",
    "../demo.html",
    "notes/../a.md",
    "notes//a.htm",
    ".git/readme.md",
    "a\\b.md",
    "./doc.html",
    "a./demo.html",
    ".hidden.md",
    "x/%2e%2e/b.md",
    "a\u0000.md",
    " a.md",
    "a.md\n",
    "a\u202eb.md",
    "a/".repeat(48) + "b.md",
    "я".repeat(512) + ".md",
  ])
    expect(fileFormat(value)).toBeUndefined();
});

test("the byte budget counts UTF-8 width and refuses invalid text", () => {
  const exact = "𝕏".repeat(maxBytes / 4);
  expect(previewText(exact)).toBe(true);
  for (const value of [
    exact + "a",
    "я".repeat(maxBytes / 2 + 1),
    "\0",
    "\ud800",
    5,
  ])
    expect(previewText(value)).toBe(false);
  expect(parsePreview({ html: exact + "a" }).kind).toBe("error");
});

test("inline style policy keeps the theme and SVG gradients without remote resources", () => {
  expect(localStyle("fill:url(#gradient);color:var(--primary)")).toBe(true);
  for (const css of [
    "background:URL(https://example.invalid/x)",
    '@import "x.css"',
    "src:local(x);@font-face{}",
    'background:image-set("https://example.invalid" 1x)',
    "u\\72l('/file')",
    "u/**/rl(x)",
    "color:red}</style><script>",
    "fill:url(#gradient) url(//somewhere)",
  ])
    expect(localStyle(css)).toBe(false);
});
