import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AgentCodeLine,
  codeLanguage,
  codeLines,
} from "../src/beui/components/agents/agent-code";
import { CodeBlock } from "../src/beui/components/agents/code-block";
import {
  highlight,
  prepareHighlighter,
} from "../src/beui/components/agents/highlight";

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
