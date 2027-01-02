import { Button } from "@inf.codes/ui/components/button";
import { forwardChatWheel } from "@inf.codes/ui/lib/chat-wheel";
import { useI18n } from "@inf.codes/ui-runtime";
import {
  Children,
  createContext,
  createElement,
  memo,
  type ReactNode,
  useContext,
  useState,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Code } from "./code";
import { equations } from "./math";
import { LiteralText, MentionText } from "./mentions";

const Syntax = createContext<{
  streaming: boolean;
  disclosureId?: string;
  math?: ReturnType<typeof equations>;
}>({ streaming: false });
function Fence({
  language,
  code,
  line,
}: {
  language: string;
  code: string;
  line?: number;
}) {
  const { streaming, disclosureId } = useContext(Syntax);
  return (
    <Code
      language={language}
      value={code}
      streaming={streaming}
      fence
      disclosureId={
        disclosureId && line !== undefined
          ? JSON.stringify(["fence", disclosureId, line])
          : undefined
      }
    />
  );
}
function InlineCode({
  children,
  offset,
  end,
}: {
  children: ReactNode;
  offset?: number;
  end?: number;
}) {
  const { math } = useContext(Syntax);
  const part = offset === undefined ? undefined : math?.byOffset.get(offset);
  return part && part.end === end ? part.content : <code>{children}</code>;
}

// A message never navigates the WebView, invokes a URL scheme or fetches
// remote media. The user can copy an explicit HTTP(S) destination.
function LinkText({ url, children }: { url?: string; children: ReactNode }) {
  const { t: tr } = useI18n("ui");
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  if (!url || !/^https?:\/\//i.test(url)) return <>{children}</>;
  return (
    <>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="inline h-auto max-w-full p-0 text-[inherit] font-normal whitespace-normal underline decoration-dotted underline-offset-2"
        title={"Copy link · " + url}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          } catch {
            setManual(true);
          }
        }}
      >
        {children}
      </Button>
      {copied && (
        <span role="status" className="ml-1 text-[12px] text-dim">
          {tr("Link copied")}
        </span>
      )}
      {manual && <span className="ml-1 select-all">{url}</span>}
    </>
  );
}

// A horizontal table can latch a trackpad gesture on the first nonzero
// deltaX, even if almost all the movement is vertical. Leave one-axis
// wheels, horizontal pans, touch scrolling and zoom native.
function scrollTable(node: HTMLDivElement | null) {
  const viewport = node?.closest<HTMLElement>('[data-slot="message-viewport"]');
  if (!node || !viewport) return;
  return forwardChatWheel(
    node,
    viewport,
    (event) => !!event.deltaX && node.scrollWidth > node.clientWidth,
  );
}

const components: Components = {
  a: ({ href, children }) => (
    <LinkText url={href}>
      <LiteralText>{children}</LiteralText>
    </LinkText>
  ),
  img: ({ alt }) => <span className="text-dim">[{alt || "Image"}]</span>,
  pre: ({ node, children }) => {
    const child = node?.children[0];
    if (child?.type !== "element" || child.tagName !== "code")
      return <pre>{children}</pre>;
    const label =
      /language-([\w.+#-]+)/i
        .exec(String(child.properties.className))?.[1]
        ?.toLowerCase() ?? "";
    const code = child.children
      .map((part) => (part.type === "text" ? part.value : ""))
      .join("")
      .replace(/\n$/, "");
    return (
      <Fence code={code} language={label} line={node?.position?.start.line} />
    );
  },
  code: ({ children, node }) => (
    <InlineCode
      offset={node?.position?.start.offset}
      end={node?.position?.end.offset}
    >
      {children}
    </InlineCode>
  ),
  table: ({ children }) => (
    <div
      ref={scrollTable}
      className="my-3 max-w-full overflow-x-auto wrap-normal"
    >
      <table className="min-w-full text-left text-[13px] [&_th]:font-medium [&_td]:px-2 [&_th]:px-2 [&_tr]:border-b [&_td]:py-1.5 [&_th]:py-1.5">
        {children}
      </table>
    </div>
  ),
};

// Decorate only Markdown prose. Code, math, links and image alt text keep
// their original meaning. Never rewrite the source or its activity offsets.
const prose: Components = {
  ...components,
  ...Object.fromEntries(
    [
      "p",
      "strong",
      "em",
      "del",
      "li",
      "td",
      "th",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
    ].map((tag) => [
      tag,
      ({
        node: _,
        children,
        ...rest
      }: React.HTMLAttributes<HTMLElement> & { node?: unknown }) =>
        createElement(
          tag,
          rest,
          Children.map(children, (child) =>
            typeof child === "string" && child.includes("@") ? (
              <MentionText text={child} />
            ) : (
              child
            ),
          ),
        ),
    ]),
  ),
};

export const Markdown = memo(function Markdown({
  text,
  answer = false,
  streaming = false,
  disclosureId,
}: {
  text: string;
  answer?: boolean;
  streaming?: boolean;
  disclosureId?: string;
}) {
  // Avoid building an unbounded syntax tree for a pasted log.
  if (text.length > 100_000 || /(?:^|\n)(?:[>*_#~-][ \t]*){500,}/.test(text))
    return (
      <p
        data-answer={answer ? "" : undefined}
        dir="auto"
        className="select-text whitespace-pre-wrap"
      >
        {text}
      </p>
    );
  const math = equations(text);
  return (
    <div
      data-answer={answer ? "" : undefined}
      dir="auto"
      className="min-w-0 max-w-full select-text [overflow-wrap:anywhere] [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_hr]:my-4 [&_h1]:text-lg [&_h2]:text-base [&_:is(h1,h2,h3,h4,h5,h6)]:mb-2 [&_:is(h1,h2,h3,h4,h5,h6)]:mt-4 [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
    >
      <Syntax.Provider value={{ streaming, math, disclosureId }}>
        <ReactMarkdown
          remarkPlugins={math ? [remarkGfm, math.syntax] : [remarkGfm]}
          components={answer && text.includes("@") ? prose : components}
        >
          {math?.text ?? text}
        </ReactMarkdown>
      </Syntax.Provider>
    </div>
  );
});
