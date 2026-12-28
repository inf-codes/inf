"use client";

import {
  createContext,
  Fragment,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "../../../lib/utils";
import {
  type CodeTheme,
  type Grammar,
  highlight,
  prepareHighlighter,
} from "./highlight";

export { codeLanguage } from "./highlight";
export type { CodeTheme };
export type AgentCodeLanguage = Grammar | "text";
export const CodeThemeContext = createContext<CodeTheme>(
  "github-dark-high-contrast",
);

type Highlight = ReturnType<typeof highlight>;
export type AgentCodeTokenLines = Highlight["tokens"];
export type AgentCodeToken = AgentCodeTokenLines[number][number];

export interface AgentCodeProps {
  code: string;
  language?: AgentCodeLanguage;
  className?: string;
}

export interface AgentCodeLineProps {
  code: string;
  tokens?: AgentCodeToken[];
  className?: string;
}

const CODE_LIMIT = 48_000;
const LINE_LIMIT = 1200;

// Bound both tokenization and the number of grid rows created by CodeBlock.
export function codeLines(code: string) {
  if (code.length > CODE_LIMIT) return;
  const lines = code.split("\n", LINE_LIMIT + 1);
  if (lines.length > LINE_LIMIT) return;
  let offset = 0;
  return lines.map((content) => {
    const line = { content, offset };
    offset += content.length + 1;
    return line;
  });
}

const cache = new Map<string, Highlight>();

export function useAgentCodeTokens(
  code: string,
  language: AgentCodeLanguage,
  streaming = false,
) {
  const theme = useContext(CodeThemeContext);
  const enabled =
    language !== "text" && code.length > 0 && code.length <= CODE_LIMIT;
  // Only short, settled blocks go in the LRU. Never retain each streamed prefix.
  const key =
    enabled && !streaming && code.length <= 8192
      ? `${theme}\0${language}\0${code}`
      : undefined;
  const [result, setResult] = useState<{
    code: string;
    language: AgentCodeLanguage;
    theme: CodeTheme;
    value: Highlight;
  }>();
  const last = useRef({ theme, language, at: -Infinity });

  useEffect(() => {
    if (!enabled) return;
    if (key) {
      const current = cache.get(key);
      if (current) {
        cache.delete(key);
        cache.set(key, current);
        setResult({ code, language, theme, value: current });
        return;
      }
    }

    let cancelled = false;
    function run() {
      if (language === "text") return;
      prepareHighlighter(language, theme)
        .then((highlighter) => {
          if (cancelled) return;
          const value =
            (key ? cache.get(key) : undefined) ??
            highlight(highlighter, code, language, theme);
          if (key) {
            cache.set(key, value);
            const first = cache.keys().next().value;
            if (cache.size > 50 && first) cache.delete(first);
          }
          last.current = { theme, language, at: performance.now() };
          setResult({ code, language, theme, value });
        })
        .catch(() => {
          // A failed import or grammar must never hide the source text.
        });
    }
    // Text renders immediately. Only repeated tokenization waits for the next tick.
    const delay =
      streaming &&
      last.current.theme === theme &&
      last.current.language === language
        ? last.current.at + 100 - performance.now()
        : 0;
    const timer = delay > 0 ? setTimeout(run, delay) : undefined;
    if (!timer) run();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, enabled, key, language, streaming, theme]);

  if (!enabled) return;
  if (
    result?.language === language &&
    result.theme === theme &&
    code.startsWith(result.code)
  ) {
    return result.value;
  }
  return key ? cache.get(key) : undefined;
}

export const AgentCodeLine = memo(function AgentCodeLine({
  code,
  tokens,
  className,
}: AgentCodeLineProps) {
  // While code streams, the tokens can lag a few characters behind the line.
  // Keep the coloured part and show the new characters plain after it: the
  // text is always current, and nothing already coloured flashes back to plain.
  const tokenText = tokens?.map((token) => token.content).join("") ?? "";
  const usable = tokens && code.startsWith(tokenText) ? tokens : undefined;
  const rest = usable ? code.slice(tokenText.length) : "";
  return (
    <span className={className}>
      {usable
        ? usable.map((token) => (
            <span
              key={`${token.offset}-${token.content}`}
              style={{ color: token.color }}
            >
              {token.content}
            </span>
          ))
        : code}
      {rest}
    </span>
  );
});

export function AgentCode({
  code,
  language = "bash",
  className,
}: AgentCodeProps) {
  const lines = useMemo(
    () => language !== "text" && codeLines(code),
    [code, language],
  );
  const highlighted = useAgentCodeTokens(code, lines ? language : "text");

  return (
    <pre
      style={highlighted?.style}
      className={cn(
        "m-0 overflow-x-auto whitespace-pre font-mono text-xs leading-5 text-foreground/85",
        className,
      )}
    >
      <code>
        {lines && highlighted
          ? lines.map((line, index) => (
              <Fragment key={line.offset}>
                <AgentCodeLine
                  code={line.content}
                  tokens={highlighted.tokens[index]}
                />
                {index < lines.length - 1 ? "\n" : null}
              </Fragment>
            ))
          : code}
      </code>
    </pre>
  );
}
