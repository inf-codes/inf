import type { HighlighterCore } from "shiki/core";

// Keep imports literal. Neither Markdown hints nor local preferences can
// request a module outside this set, even in a disconnected WebView.
const grammars = {
  bash: () => import("shiki/langs/bash.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
};
const themes = {
  "github-light-high-contrast": () =>
    import("shiki/themes/github-light-high-contrast.mjs"),
  "github-dark-high-contrast": () =>
    import("shiki/themes/github-dark-high-contrast.mjs"),
  "light-plus": () => import("shiki/themes/light-plus.mjs"),
  "dark-plus": () => import("shiki/themes/dark-plus.mjs"),
  "gruvbox-light-hard": () => import("shiki/themes/gruvbox-light-hard.mjs"),
  dracula: () => import("shiki/themes/dracula.mjs"),
};
export type CodeTheme = keyof typeof themes;
export type Grammar = keyof typeof grammars;

const aliases = new Map<string, Grammar>([
  ["ts", "typescript"],
  ["js", "javascript"],
  ["jsx", "tsx"],
  ["rs", "rust"],
  ["py", "python"],
  ["sh", "bash"],
  ["shell", "bash"],
  ["zsh", "bash"],
]);

export function codeLanguage(hint: string): Grammar | undefined {
  const name = hint.toLowerCase();
  return Object.hasOwn(grammars, name) ? (name as Grammar) : aliases.get(name);
}

let core: Promise<HighlighterCore> | undefined;

async function createCore() {
  const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] =
    await Promise.all([
      import("shiki/core"),
      import("shiki/engine/javascript"),
    ]);
  // The WebViews forbid dynamic WebAssembly execution.
  return createHighlighterCore({
    engine: createJavaScriptRegexEngine({ forgiving: true }),
    langs: [],
    themes: [],
  });
}

export async function prepareHighlighter(lang: Grammar, theme: CodeTheme) {
  core ??= createCore().catch((error) => {
    core = undefined;
    throw error;
  });
  const [highlighter, grammar, palette] = await Promise.all([
    core,
    grammars[lang](),
    themes[theme](),
  ]);
  // Concurrent blocks share module loads. Register each resource only once.
  if (!highlighter.getLoadedLanguages().includes(lang))
    highlighter.loadLanguageSync(grammar.default);
  if (!highlighter.getLoadedThemes().includes(theme))
    highlighter.loadThemeSync(palette.default);
  return highlighter;
}

// Some editor colors assume a token background or fall below 4.5:1 on
// their own scheme's paper. Use readable shades for the text-only spans.
const colorReplacements = {
  "github-light-high-contrast": { "#f6f8fa": "#747576", "#e6eaef": "#737578" },
  "github-dark-high-contrast": { "#151b23": "#75787d" },
  "light-plus": { "#d16969": "#b45a5a" },
  "dark-plus": {
    "#000080": "#8282c1",
    "#646695": "#8385aa",
    "#808080": "#888888",
  },
  dracula: { "#6272a4": "#8692b9" },
  "gruvbox-light-hard": {
    "#458588": "#3d7679",
    "#928374": "#786b5f",
    "#b57614": "#986311",
    "#b16286": "#9e5777",
    "#79740e": "#75710e",
    "#689d6a": "#4f7751",
    "#d79921": "#906716",
    "#7c6f64": "#786c61",
    "#d65d0e": "#b64f0c",
    "#98971a": "#727114",
  },
};

export function highlight(
  highlighter: HighlighterCore,
  code: string,
  lang: Grammar,
  theme: CodeTheme,
) {
  const { tokens, bg, fg } = highlighter.codeToTokens(code, {
    lang,
    theme,
    colorReplacements,
    tokenizeMaxLineLength: 3000,
    // The JS engine compiles regexes on first use, including on slower phones.
    tokenizeTimeLimit: 200,
  });
  return { tokens, style: { backgroundColor: bg, color: fg } };
}
