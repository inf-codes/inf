import {
  type CodeTheme,
  CodeThemeContext,
  codeLanguage,
} from "@inf.codes/ui/agents/agent-code";
import { CodeBlock } from "@inf.codes/ui/agents/code-block";
import { FileDiff } from "@inf.codes/ui/agents/file-diff";
import { type ReactNode, useSyncExternalStore } from "react";

function subscribe(update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-code-theme", "class"],
  });
  return () => observer.disconnect();
}
function current(): CodeTheme {
  const theme = document.documentElement.dataset.codeTheme;
  switch (theme) {
    case "dark-plus":
    case "light-plus":
    case "github-light-high-contrast":
    case "github-dark-high-contrast":
    case "gruvbox-light-hard":
    case "dracula":
      return theme;
    default:
      return document.documentElement.classList.contains("dark")
        ? "github-dark-high-contrast"
        : "github-light-high-contrast";
  }
}

export function SyntaxTheme({ children }: { children: ReactNode }) {
  const value = useSyncExternalStore<CodeTheme>(
    subscribe,
    current,
    () => "github-light-high-contrast",
  );
  return (
    <CodeThemeContext.Provider value={value}>
      {children}
    </CodeThemeContext.Provider>
  );
}
export function Code({
  value,
  language,
  file,
  streaming = false,
}: {
  value: string;
  language: string;
  file?: string;
  streaming?: boolean;
}) {
  return (
    <div dir="ltr" data-slot="reply-code" className="min-w-0">
      {/^(diff|patch|changes)$/i.test(language) ? (
        <FileDiff
          patch={value}
          file={file}
          copyText={value}
          status={streaming ? "streaming" : "complete"}
          labels={{ applied: "File changes" }}
        />
      ) : (
        <CodeBlock
          code={value}
          language={codeLanguage(language) ?? "text"}
          filename={file}
          status={streaming ? "streaming" : "complete"}
          wrap
          labels={{ copy: "Copy code" }}
        />
      )}
    </div>
  );
}
