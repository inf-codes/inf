import {
  createContext,
  memo,
  type ReactNode,
  useContext,
  useMemo,
} from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AgentCodeLanguage } from "../beui/components/agents/agent-code";
import { CodeBlock } from "../beui/components/agents/code-block";

const aliases = new Map<string, AgentCodeLanguage>([
  ["ts", "typescript"],
  ["typescript", "typescript"],
  ["tsx", "tsx"],
  ["js", "javascript"],
  ["javascript", "javascript"],
  ["jsx", "tsx"],
  ["rs", "rust"],
  ["rust", "rust"],
  ["py", "python"],
  ["python", "python"],
  ["css", "css"],
  ["html", "html"],
  ["sql", "sql"],
  ["sh", "bash"],
  ["shell", "bash"],
  ["zsh", "bash"],
  ["bash", "bash"],
  ["json", "json"],
  ["diff", "diff"],
]);

// Markdown is provided by an agent. Never fetch embeds, open app routes or
// turn CLI output into a command. HTML stays escaped by react-markdown.
export function externalUrl(input: string) {
  if (!/^https?:\/\//i.test(input)) return "";
  try {
    const url = new URL(input);
    return url.username || url.password ? "" : url.href;
  } catch {
    return "";
  }
}

function WebLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
      className="font-medium underline underline-offset-4"
    >
      {children}
    </a>
  );
}

type FileLink = (path: string, label: ReactNode) => ReactNode;
const FileLinkContext = createContext<FileLink | undefined>(undefined);

const components: Components = {
  a({ href, children }) {
    const renderFileLink = useContext(FileLinkContext);
    if (!href) return children;
    const url = externalUrl(href);
    if (url) return <WebLink href={url}>{children}</WebLink>;
    return renderFileLink?.(href, children) ?? children;
  },
  img({ alt, src }) {
    if (!src || typeof src !== "string") return <>{alt}</>;
    return <WebLink href={src}>{alt || src}</WebLink>;
  },
  table({ children }) {
    return (
      <div className="my-3 max-w-full overflow-x-auto overscroll-contain">
        <table className="min-w-full text-left text-[13px] [&_th]:font-medium [&_td]:px-2 [&_th]:px-2 [&_tr]:border-b [&_td]:py-1.5 [&_th]:py-1.5">
          {children}
        </table>
      </div>
    );
  },
};
const plugins = [remarkGfm];

export const ChatResponse = memo(function ChatResponse({
  text,
  streaming = false,
  renderFileLink,
}: {
  text: string;
  streaming?: boolean;
  /** Resolve a path against this reply's own artifacts. Never navigate to it. */
  renderFileLink?: FileLink;
}) {
  const renderers = useMemo<Components>(
    () => ({
      ...components,
      pre({ node, children }) {
        const code = node?.children[0];
        if (code?.type !== "element" || code.tagName !== "code")
          return <pre>{children}</pre>;
        const raw = code.children
          .map((part) => (part.type === "text" ? part.value : ""))
          .join("")
          .replace(/\n$/, "");
        const hint = /language-([\w.+#-]+)/i
          .exec(String(code.properties.className))?.[1]
          ?.toLowerCase();
        const language = aliases.get(hint ?? "") ?? "text";
        return (
          <CodeBlock
            code={raw}
            language={language}
            filename={language === "text" ? hint?.slice(0, 40) : undefined}
            status={streaming ? "streaming" : "complete"}
            className="my-3 min-w-0 max-w-full"
            maxHeight={440}
          />
        );
      },
    }),
    [streaming],
  );
  return (
    <div
      dir="auto"
      className="min-w-0 max-w-full [overflow-wrap:anywhere] [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_hr]:my-4 [&_h1]:text-lg [&_h2]:text-base [&_:is(h1,h2,h3,h4,h5,h6)]:mb-2 [&_:is(h1,h2,h3,h4,h5,h6)]:mt-4 [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
    >
      <FileLinkContext value={renderFileLink}>
        <Markdown
          components={renderers}
          remarkPlugins={plugins}
          urlTransform={(url, key) =>
            key === "href" &&
            renderFileLink &&
            /^(?:\/(?!\/)|~\/|[a-z]:[/\\]|file:\/\/\/|sandbox:\/mnt\/data\/)/i.test(
              url,
            )
              ? url
              : externalUrl(url)
          }
        >
          {text}
        </Markdown>
      </FileLinkContext>
    </div>
  );
});
