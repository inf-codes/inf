import { memo, type ReactNode, useContext, useMemo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { codeLanguage } from "../beui/components/agents/agent-code";
import { CodeBlock } from "../beui/components/agents/code-block";
import { FileDiff } from "../beui/components/agents/file-diff";
import { inlineMarkdown } from "../lib/inline-markdown";
import {
  Fence,
  Paragraph,
  ResponseContext,
  type ResponseProps,
} from "./chat-blocks";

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

const components: Components = {
  code({ node, ...props }) {
    const { parts } = useContext(ResponseContext);
    const start = node?.position?.start.offset;
    const part = start === undefined ? undefined : parts?.get(start);
    return part && part.end === node?.position?.end.offset ? (
      part.content
    ) : (
      <code {...props} />
    );
  },
  a({ href, children }) {
    const { renderFileLink, renderRelative } = useContext(ResponseContext);
    if (!href) return children;
    const url = externalUrl(href);
    if (url) return <WebLink href={url}>{children}</WebLink>;
    return (
      renderRelative?.(href, children, false) ??
      renderFileLink?.(href, children) ??
      children
    );
  },
  p({ node, children }) {
    const { renderFileLink, inline } = useContext(ResponseContext);
    return (
      <Paragraph
        node={node}
        renderText={(text, key) => (
          <ChatResponse
            key={key}
            text={text}
            renderFileLink={renderFileLink}
            inline={inline}
          />
        )}
      >
        {children}
      </Paragraph>
    );
  },
  pre({ node, children }) {
    const {
      streaming,
      textStart = 0,
      Patch = FileDiff,
    } = useContext(ResponseContext);
    const offset = node?.position?.start.offset;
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
    const language = codeLanguage(hint ?? "") ?? "text";
    return (
      <Fence node={node} body={raw}>
        {language === "diff" || hint === "patch" ? (
          <Patch
            offset={offset === undefined ? undefined : textStart + offset}
            patch={raw}
            status={streaming ? "streaming" : "complete"}
            className="my-3 min-w-0 max-w-full"
            maxHeight={440}
          />
        ) : (
          <CodeBlock
            code={raw}
            language={language}
            filename={language === "text" ? hint?.slice(0, 40) : undefined}
            status={streaming ? "streaming" : "complete"}
            className="my-3 min-w-0 max-w-full"
            maxHeight={440}
          />
        )}
      </Fence>
    );
  },
  img({ alt, src }) {
    const { renderRelative } = useContext(ResponseContext);
    if (!src || typeof src !== "string") return <>{alt}</>;
    if (!externalUrl(src)) return renderRelative?.(src, alt, true) ?? alt;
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

export const ChatResponse = memo(function ChatResponse(props: ResponseProps) {
  const {
    text,
    textStart = 0,
    footer,
    renderFileLink,
    renderRelative,
    inline,
  } = props;
  // An unfinished inline range must stop before a provider's final line.
  // Markdown still sees the complete fragment and decides if it is literal.
  const end =
    footer && footer.offset >= textStart
      ? footer.offset - textStart
      : undefined;
  const marked = useMemo(
    () =>
      inlineMarkdown(
        text,
        inline?.(end === undefined ? text : text.slice(0, end)),
      ),
    [text, inline, end],
  );
  return (
    <div
      dir="auto"
      className="min-w-0 max-w-full [overflow-wrap:anywhere] [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_hr]:my-4 [&_h1]:text-lg [&_h2]:text-base [&_:is(h1,h2,h3,h4,h5,h6)]:mb-2 [&_:is(h1,h2,h3,h4,h5,h6)]:mt-4 [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
    >
      <ResponseContext
        value={marked ? { ...props, parts: marked.byOffset } : props}
      >
        <Markdown
          components={components}
          remarkPlugins={marked ? [...plugins, marked.syntax] : plugins}
          urlTransform={(url, key) =>
            (renderRelative && !/^[\\/#]|:/.test(url)) ||
            (key === "href" &&
              renderFileLink &&
              /^(?:\/(?!\/)|~\/|[a-z]:[/\\]|file:\/\/\/|sandbox:\/mnt\/data\/)/i.test(
                url,
              ))
              ? url
              : externalUrl(url)
          }
        >
          {marked?.text ?? text}
        </Markdown>
      </ResponseContext>
    </div>
  );
});
