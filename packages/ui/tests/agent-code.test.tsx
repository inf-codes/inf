import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AgentCodeLine,
  codeLanguage,
  codeLines,
} from "../src/beui/components/agents/agent-code";
import { CodeBlock } from "../src/beui/components/agents/code-block";
import {
  FileDiff,
  parseDiff,
  sourceLanguage,
} from "../src/beui/components/agents/file-diff";
import {
  highlight,
  prepareHighlighter,
} from "../src/beui/components/agents/highlight";
import { ChatResponse } from "../src/components/chat-response";

test("Markdown hints and source extensions only resolve local grammars", () => {
  expect(codeLanguage("JSX")).toBe("tsx");
  expect(codeLanguage("rs")).toBe("rust");
  expect(codeLanguage("zsh")).toBe("bash");
  for (const hint of [
    "constructor",
    "__proto__",
    "other",
    "../js",
    "https://example.test/py",
  ])
    expect(codeLanguage(hint)).toBeUndefined();
});

test("concurrent blocks share the JS engine and preserve whitespace in all local grammars", async () => {
  const sources = {
    typescript: "const n: number = 1;",
    tsx: 'const Link = () => <a href="/">Test</a>;',
    javascript: "function run() { return 7 }",
    bash: 'echo "$1"',
    json: '{"ok": true}',
    html: "<div>text &amp; ☀</div>",
    css: "div { color: red }",
    rust: "fn main() {}",
    python: "def run():\n\treturn 1",
    sql: "SELECT 12",
    diff: "-old\n+new",
  };
  const theme = "dracula";
  const [first, second] = await Promise.all([
    prepareHighlighter("typescript", theme),
    prepareHighlighter("typescript", theme),
  ]);
  expect(first).toBe(second);
  expect(first.getLoadedLanguages()).not.toContain("python");
  expect(first.getLoadedThemes()).toEqual([theme]);
  for (const [hint, snippet] of Object.entries(sources)) {
    const lang = codeLanguage(hint);
    if (!lang) throw Error(hint);
    const highlighter = await prepareHighlighter(lang, theme);
    expect(highlighter).toBe(first);
    const code = `\t${snippet}  \n\n`;
    const { tokens } = highlight(highlighter, code, lang, theme);
    expect(
      tokens
        .map((line) => line.map((token) => token.content).join(""))
        .join("\n"),
    ).toBe(code);
    expect(
      new Set(tokens.flat().map((token) => token.color)).size,
    ).toBeGreaterThan(1);
  }
  const light = await prepareHighlighter("typescript", "light-plus");
  expect(light).toBe(first);
  const ts = sources.typescript;
  const darkResult = highlight(first, ts, "typescript", theme);
  const lightResult = highlight(light, ts, "typescript", "light-plus");
  expect(lightResult.style.backgroundColor).not.toBe(
    darkResult.style.backgroundColor,
  );
  expect(lightResult.tokens[0][0].color).not.toBe(
    darkResult.tokens[0][0].color,
  );
});

test("streamed suffixes are escaped and mismatched tokens cannot replace the original text", () => {
  const tokens = [{ content: "return", offset: 0, color: "#ffaabb" }];
  const render = (code: string) =>
    renderToStaticMarkup(<AgentCodeLine code={code} tokens={tokens} />);
  expect(render("return\t<img src=x>  ")).toContain(
    "return</span>\t&lt;img src=x&gt;  ",
  );
  expect(render("  changed")).toBe("<span>  changed</span>");
});

test("long or line-dense snippets stay readable without creating thousands of rows", () => {
  for (const code of ["x".repeat(48_001), "x\n".repeat(1201)]) {
    expect(codeLines(code)).toBeUndefined();
    const html = renderToStaticMarkup(<CodeBlock code={code} />);
    expect(html).toContain(code);
    expect(html).not.toContain("grid-cols-");
  }
});

test("unified patches keep file hints, hunk counters and marker-like source separate", () => {
  const patch = [
    "diff --git a/maze test.ts b/maze test.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/maze test.ts\t2026-01-01",
    "@@ -0,0 +1,2 @@",
    "+const count = 2;",
    "+++ count;",
    '--- "a/check maze.PY"',
    "+++ /dev/null",
    "@@ -5,2 +0,0 @@",
    "-def solve():",
    "--- count",
    "\\ No newline at end of file",
    "diff --git a/old file.ts b/new file.rs",
    "@@ -7 +8 @@ some context",
    " fn main() {}",
  ].join("\r\n");
  const { sections, additions, deletions } = parseDiff(patch);
  expect(sections.map((part) => part.file)).toEqual([
    "maze test.ts",
    "check maze.PY",
    "new file.rs",
  ]);
  expect(sections.map((part) => sourceLanguage(part.file))).toEqual([
    "typescript",
    "python",
    "rust",
  ]);
  expect([additions, deletions]).toEqual([2, 2]);
  expect(sections[0].lines.at(-1)).toMatchObject({
    type: "added",
    content: "++ count;",
    newLine: 2,
  });
  expect(sections[1].lines.at(-2)).toMatchObject({
    type: "removed",
    content: "-- count",
    oldLine: 6,
  });
  expect(sections[1].lines.at(-1)?.metadata).toBe(true);
  expect(sections[2].lines.at(-1)).toMatchObject({
    content: "fn main() {}",
    oldLine: 7,
    newLine: 8,
  });
});

test("diff metadata is a basename hint only and cannot request arbitrary grammars or resources", () => {
  for (const header of [
    "+++ b/src/maze.ts",
    '+++ "b/src/maze.ts"',
    "--- a/maze.ts\n+++ /dev/null",
    "diff --git a/maze.ts b/maze.ts",
  ])
    expect(parseDiff(header).sections[0].file).toBe("maze.ts");
  for (const path of [
    "b/../other.ts",
    "/absolute.ts",
    "https://example.test/x.ts",
    "b/suspicious.ts?file=x",
    "b/x\u202ets",
    "b/a\\b.ts",
    "a".repeat(257),
  ]) {
    const body = `+++ ${path}\n+<img src=x>`;
    expect(parseDiff(body).sections[0].file).toBeUndefined();
    const html = renderToStaticMarkup(<FileDiff patch={body} open />);
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).not.toContain("<img");
  }
  for (const file of ["notes.txt", "README", "file.constructor"])
    expect(sourceLanguage(file)).toBeUndefined();
});

test("both diff fences start closed and ordinary Markdown code remains expanded", () => {
  const text = [
    "~~~diff\n+++ b/maze.ts\n+hidden\n~~~",
    "~~~patch\n-old\n+new\n~~~",
    "~~~ts\nconst visible = 1;\n~~~",
  ].join("\n\n");
  for (const streaming of [false, true]) {
    const html = renderToStaticMarkup(
      <ChatResponse text={text} streaming={streaming} />,
    );
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
    expect(html).toContain("maze.ts");
    expect(html).toContain("const visible = 1;");
    expect(html).not.toContain("file-diff-viewport");
    expect(html).not.toContain("+hidden");
  }
});

test("oversized patches retain their summary and raw text without per-line elements", () => {
  const lines = Array.from({ length: 1201 }, (_, index) => ({
    id: String(index),
    content: "x",
    type: "added" as const,
  }));
  const structured = renderToStaticMarkup(<FileDiff lines={lines} open />);
  expect(structured).toContain("+1201");
  expect(structured).toContain("+x\n+x");
  expect(structured).not.toContain("data-change=");
  for (const [body, count] of [
    [`+${"x".repeat(48_001)}`, 1],
    ["+x\n".repeat(1201), 1201],
  ] as const) {
    const patch = `--- a/test.ts\n+++ b/test.ts\n-old\n${body}`;
    expect(parseDiff(patch)).toMatchObject({
      additions: count,
      deletions: 1,
      sections: [],
      plain: patch,
    });
    const html = renderToStaticMarkup(<FileDiff patch={patch} open />);
    expect(html).toContain(patch);
    expect(html).toContain(`+${count}`);
    expect(html).toContain("−1");
    expect(html).not.toContain("data-change=");
  }
});
