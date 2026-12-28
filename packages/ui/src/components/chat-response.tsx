import {
  Children,
  createContext,
  memo,
  type ReactNode,
  useContext,
  useMemo,
} from "react";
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

// Scoped to the current transcript by the trusted chat renderer.
export const ChatSite = createContext<{
  computer: string;
  bareSites(
    text: string,
  ): Iterable<{ start: number; end: number; url: string }>;
  open(event: MouseEvent, href: string): void;
} | null>(null);

function WebLink({
  href,
  original = href,
  children,
  bare,
}: {
  href: string;
  original?: string;
  children: ReactNode;
  bare?: boolean;
}) {
  const site = useContext(ChatSite);
  const local =
    site &&
    /^https?:\/\/(localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#]|$)/i.test(original);
  return (
    <a
      href={href}
      onClick={
        local
          ? (event) => {
              event.preventDefault();
              site.open(event.nativeEvent, original);
            }
          : undefined
      }
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
      className={
        local ? "font-medium" : "font-medium underline underline-offset-4"
      }
    >
      {local ? (
        <>
          <span className="underline underline-offset-4">{children}</span>
          {!bare &&
            children !== href &&
            children !== href.replace(/\/$/, "") && (
              <bdi className="text-muted-foreground"> ({href})</bdi>
            )}{" "}
          <bdi className="inline-block max-w-full text-[0.875em] text-muted-foreground">
            {site.computer}
          </bdi>
        </>
      ) : (
        children
      )}
    </a>
  );
}

// A horizontal table can latch a trackpad gesture on the first nonzero
// deltaX, even if almost all the movement is vertical. Leave one-axis
// wheels, horizontal pans, touch scrolling and zoom native.
function scrollTable(node: HTMLDivElement | null) {
  const viewport = node?.closest<HTMLElement>('[data-slot="message-viewport"]');
  if (!node || !viewport) return;
  const onWheel = (event: WheelEvent) => {
    if (
      !event.deltaX ||
      Math.abs(event.deltaX) >= Math.abs(event.deltaY) ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.defaultPrevented ||
      !event.cancelable ||
      node.scrollWidth <= node.clientWidth
    )
      return;
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? Number.parseFloat(getComputedStyle(node).lineHeight) || 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? viewport.clientHeight
          : 1;
    event.preventDefault();
    viewport.scrollBy(0, event.deltaY * unit);
  };
  node.addEventListener("wheel", onWheel, { passive: false });
  return () => node.removeEventListener("wheel", onWheel);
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
    if (url)
      return (
        <WebLink href={url} original={href}>
          {children}
        </WebLink>
      );
    return (
      renderRelative?.(href, children, false) ??
      renderFileLink?.(href, children) ??
      children
    );
  },
  p({ node, children }) {
    const { renderFileLink, inline, text } = useContext(ResponseContext);
    const site = useContext(ChatSite);
    // Inspect only the Markdown parser's literal text. Leave code spans,
    // escapes, existing links and nested components completely intact.
    if (
      site &&
      node?.children.some(
        (part) =>
          part.type === "text" &&
          /(?:localhost|127\.0\.0\.1):\d/i.test(part.value),
      )
    ) {
      children = Children.map(children, (child, index) => {
        const part = node?.children[index];
        const from = part?.position?.start.offset;
        if (
          typeof child !== "string" ||
          part?.type !== "text" ||
          from === undefined ||
          !text.startsWith(child, from)
        )
          return child;
        const result: ReactNode[] = [];
        let cursor = 0;
        for (const { start, end, url } of site.bareSites(child)) {
          if (!start && from && !/\s/.test(text[from - 1])) continue;
          result.push(
            child.slice(cursor, start),
            <WebLink bare key={start} href={url}>
              {child.slice(start, end)}
            </WebLink>,
          );
          cursor = end;
        }
        return cursor ? [...result, child.slice(cursor)] : child;
      });
    }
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
    const url = externalUrl(src);
    if (!url) return renderRelative?.(src, alt, true) ?? alt;
    return (
      <WebLink href={url} original={src}>
        {alt || url}
      </WebLink>
    );
  },
  table({ children }) {
    return (
      <div
        ref={scrollTable}
        className="my-3 max-w-full overflow-x-auto wrap-normal"
      >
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
          // Keep the written authority for the mobile action check. WebLink
          // still renders the canonical external URL in the anchor.
          urlTransform={(url, key) =>
            (renderRelative && !/^[\\/#]|:/.test(url)) ||
            (key === "href" &&
              renderFileLink &&
              /^(?:\/(?!\/)|~\/|[a-z]:[/\\]|file:\/\/\/|sandbox:\/mnt\/data\/)/i.test(
                url,
              )) ||
            externalUrl(url)
              ? url
              : ""
          }
        >
          {marked?.text ?? text}
        </Markdown>
      </ResponseContext>
    </div>
  );
});
