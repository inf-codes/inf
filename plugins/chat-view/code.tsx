import {
  type CodeTheme,
  CodeThemeContext,
  codeLanguage,
} from "@inf.codes/ui/agents/agent-code";
import { CodeBlock } from "@inf.codes/ui/agents/code-block";
import { FileDiff, type FileDiffProps } from "@inf.codes/ui/agents/file-diff";
import { type ReactNode, useContext, useSyncExternalStore } from "react";
import { type Reply, ReplyTurn, useDisclosure } from "./disclosure";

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
function SavedPatch({
  turn,
  id,
  ...props
}: FileDiffProps & {
  turn: Reply;
  id: string;
}) {
  const disclosure = useDisclosure(turn, "code-patch", [id]);
  return <FileDiff {...props} {...disclosure} />;
}

export function Code({
  value,
  language,
  file,
  streaming = false,
  fence = false,
  disclosureId,
}: {
  value: string;
  language: string;
  file?: string;
  streaming?: boolean;
  fence?: boolean;
  disclosureId?: string;
}) {
  const turn = useContext(ReplyTurn);
  const resolved = codeLanguage(language) ?? "text";
  const patch = {
    patch: value,
    file,
    copyText: value,
    maxHeight: fence ? 440 : undefined,
    status: streaming ? "streaming" : "complete",
    labels: { applied: "File changes" },
  } satisfies FileDiffProps;
  return (
    <div
      dir="ltr"
      data-slot="reply-code"
      className={fence ? "my-3 min-w-0 max-w-full" : "min-w-0"}
    >
      {/^(diff|patch|changes)$/i.test(language) ? (
        turn && disclosureId ? (
          <SavedPatch turn={turn} id={disclosureId} {...patch} />
        ) : (
          <FileDiff {...patch} />
        )
      ) : (
        <CodeBlock
          code={value}
          language={resolved}
          filename={
            file ??
            (fence && resolved === "text" && language
              ? language.slice(0, 40)
              : undefined)
          }
          status={streaming ? "streaming" : "complete"}
          maxHeight={fence ? 440 : undefined}
          wrap={!fence}
          labels={{ copy: "Copy code" }}
        />
      )}
    </div>
  );
}
