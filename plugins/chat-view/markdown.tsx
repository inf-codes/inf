import { Button } from "@inf.codes/ui/components/button";
import {
  createContext,
  memo,
  type ReactNode,
  useContext,
  useState,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Code } from "./code";
import { equations } from "./math";

const Syntax = createContext<{
  streaming: boolean;
  math?: ReturnType<typeof equations>;
}>({ streaming: false });
function Fence({ language, code }: { language: string; code: string }) {
  const { streaming } = useContext(Syntax);
  return <Code language={language} value={code} streaming={streaming} />;
}
function InlineCode({
  children,
  offset,
}: {
  children: ReactNode;
  offset?: number;
}) {
  const { math } = useContext(Syntax);
  return (
    (offset !== undefined
      ? math?.byOffset.get(offset)?.content
      : undefined) ?? (
      <code className="rounded-[4px] bg-subtle px-1 py-[2px] font-mono text-[0.93em]">
        {children}
      </code>
    )
  );
}

// A message never navigates the WebView, invokes a URL scheme or fetches
// remote media. The user can copy an explicit HTTP(S) destination.
function LinkText({ url, children }: { url?: string; children: ReactNode }) {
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
          Link copied
        </span>
      )}
      {manual && <span className="ml-1 select-all">{url}</span>}
    </>
  );
}

const components: Components = {
  a: ({ href, children }) => <LinkText url={href}>{children}</LinkText>,
  img: ({ alt }) => <span className="text-dim">[{alt || "Image"}]</span>,
  pre: ({ node, children }) => {
    const child = node?.children[0];
    if (child?.type !== "element" || child.tagName !== "code")
      return <pre>{children}</pre>;
    const label = String(child.properties.className ?? "").replace(
      /^language-/,
      "",
    );
    const code = child.children
      .map((part) => (part.type === "text" ? part.value : ""))
      .join("")
      .replace(/\n$/, "");
    return <Fence code={code} language={label} />;
  },
  code: ({ children, node }) => (
    <InlineCode offset={node?.position?.start.offset}>{children}</InlineCode>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-left text-[14px] [&_tr+tr]:border-t [&_th]:bg-subtle [&_th]:p-2 [&_td]:p-2 [&_tr]:border-border">
        {children}
      </table>
    </div>
  ),
  blockquote: ({ children }) => (
    <blockquote className="m-0 border-l-2 border-dim/50 pl-3 text-dim">
      {children}
    </blockquote>
  ),
  ul: ({ children }) => <ul className="m-0 list-disc pl-5">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="m-0 list-decimal pl-5">
      {children}
    </ol>
  ),
  li: ({ children }) => (
    <li className="my-1 first:mt-0 last:mb-0">{children}</li>
  ),
  hr: () => <hr className="border-t border-border" />,
  input: ({ checked }) => <span aria-hidden="true">{checked ? "☑" : "☐"}</span>,
};

export const Markdown = memo(function Markdown({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  // Avoid building an unbounded syntax tree for a pasted log.
  if (text.length > 100_000 || /(?:^|\n)(?:[>*_#~-][ \t]*){500,}/.test(text))
    return (
      <p dir="auto" className="whitespace-pre-wrap">
        {text}
      </p>
    );
  const math = equations(text);
  return (
    <div
      data-answer=""
      dir="auto"
      className="min-w-0 space-y-3 [&_h1]:text-[22px] [&_h2]:text-[19px] [&_h3]:text-[17px] [&_:is(h1,h2,h3,h4,h5,h6)]:my-2 [&_p]:whitespace-pre-wrap"
    >
      <Syntax.Provider value={{ streaming, math }}>
        <ReactMarkdown
          remarkPlugins={math ? [remarkGfm, math.syntax] : [remarkGfm]}
          components={components}
        >
          {math?.text ?? text}
        </ReactMarkdown>
      </Syntax.Provider>
    </div>
  );
});
