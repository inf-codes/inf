import {
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
} from "react";
import type { ExtraProps } from "react-markdown";
import type { FileDiffProps } from "../beui/components/agents/file-diff";
import type { InlinePart } from "../lib/inline-markdown";

export type ChatPatch = FileDiffProps & { offset?: number };

export type ChatBlock = {
  name: string;
  body: string;
  /** Absolute UTF-16 offset in the complete reply, including clipped text. */
  offset: number;
  fallback: ReactNode;
} & (
  | { kind: "fence"; status: "streaming" | "closed" | "unclosed" }
  | { kind: "directive"; provider?: string }
);

export interface ResponseProps {
  text: string;
  /** Start of this Markdown fragment in the complete reply. */
  textStart?: number;
  /** Source ranges in this fragment, owned by a trusted message renderer. */
  inline?: (text: string) => readonly InlinePart[];
  streaming?: boolean;
  Block?: ComponentType<ChatBlock>;
  /** An exact, standalone footer from the originating provider. */
  footer?: { provider: string; name: string; line: string; offset: number };
  /** Optional patch renderer with the opening fence's absolute position. */
  Patch?: ComponentType<ChatPatch>;
  /** Resolve a path against this reply's own artifacts. Never navigate to it. */
  renderFileLink?: (path: string, label: ReactNode) => ReactNode;
  /** Resolve local links within a document preview, without direct navigation. */
  renderRelative?: (
    path: string,
    label: ReactNode,
    image: boolean,
  ) => ReactNode;
}

export const ResponseContext = createContext<
  ResponseProps & { parts?: ReadonlyMap<number, InlinePart> }
>({ text: "" });

// Use the Markdown parser's exact source range. Its code text alone cannot
// distinguish a final closing fence from an interrupted model response.
export function Fence({
  node,
  body,
  children,
}: ExtraProps & { body: string; children: ReactNode }) {
  const { text, textStart = 0, streaming, Block } = useContext(ResponseContext);
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  if (!Block || start === undefined || end === undefined) return children;
  const source = text.slice(start, end);
  const opening =
    /^([\x60]{3,}|~{3,})[ \t]*([a-z][a-z0-9-]{0,63})[ \t]*(?:\r?\n|$)/.exec(
      source,
    );
  if (!opening) return children;
  const [, mark, name] = opening;
  const last = source.slice(source.lastIndexOf("\n") + 1);
  const closing = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/.exec(last);
  const closed = closing?.[1].startsWith(mark);
  return (
    <Block
      kind="fence"
      offset={textStart + start}
      name={name}
      body={body}
      status={closed ? "closed" : streaming ? "streaming" : "unclosed"}
      fallback={children}
    />
  );
}

// Only standalone lines in plain paragraph text are directives. In particular,
// don't interpret escaped examples, inline code, links or fenced code as files.
export function Paragraph({
  node,
  children,
  renderText,
}: ExtraProps & {
  children?: ReactNode;
  renderText: (text: string, key: number) => ReactNode;
}) {
  const { text, textStart = 0, Block, footer } = useContext(ResponseContext);
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  if (!Block || start === undefined || end === undefined)
    return <p>{children}</p>;
  let cursor = start;
  const parts: ReactNode[] = [];
  for (const part of node?.children ?? []) {
    if (part.type !== "text" || !part.value.includes("::")) continue;
    const from = part.position?.start.offset;
    const to = part.position?.end.offset;
    if (from === undefined || to === undefined) continue;
    for (const match of text
      .slice(from, to)
      .matchAll(/^ {0,3}::([a-z][a-z0-9-]{0,63})\{([^\r\n]*)\}[ \t]*$/gm)) {
      const offset = from + match.index;
      const after = offset + match[0].length;
      if (
        !/^ {0,3}$/.test(
          text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset),
        ) ||
        (after < text.length && !/[\r\n]/.test(text[after]))
      )
        continue;
      const before = text.slice(cursor, offset).trim();
      if (before) parts.push(renderText(before, cursor));
      parts.push(
        <Block
          key={offset}
          kind="directive"
          offset={textStart + offset}
          name={match[1]}
          body={match[2]}
          fallback={<p>{match[0]}</p>}
        />,
      );
      cursor = after;
    }
  }
  // The caller may recognize an opaque provider marker. Only replace a
  // literal final text line, never quoted prose, examples or Markdown code.
  const last = node?.children.at(-1);
  if (
    footer &&
    node?.position?.start.column === 1 &&
    last?.type === "text" &&
    last.value.endsWith(footer.line) &&
    text.trimEnd().length === end &&
    text.endsWith(footer.line, end)
  ) {
    const offset = end - footer.line.length;
    if (
      offset >= cursor &&
      textStart + offset === footer.offset &&
      (offset === 0 || text[offset - 1] === "\n")
    ) {
      const before = text.slice(cursor, offset).trim();
      if (before) parts.push(renderText(before, cursor));
      parts.push(
        <Block
          key={offset}
          kind="directive"
          offset={textStart + offset}
          provider={footer.provider}
          name={footer.name}
          body={footer.line}
          fallback={<p>{footer.line}</p>}
        />,
      );
      return parts;
    }
  }
  if (!parts.length) return <p>{children}</p>;
  const rest = text.slice(cursor, end).trim();
  if (rest) parts.push(renderText(rest, cursor));
  return parts;
}
