import type { Construct, Extension, State } from "micromark-util-types";
import type { ReactNode } from "react";
import type { Processor } from "unified";

export interface InlinePart {
  start: number;
  end: number;
  content: ReactNode;
}

// Keep UTF-16 offsets intact for fenced blocks and directives. A line with
// just "=" inside a display must never turn the preceding line into a heading.
// Only exact offsets supplied by the caller are eligible, never user markers.
const marker = "\uE000";

export function inlineMarkdown(text: string, parts?: readonly InlinePart[]) {
  if (!parts?.length) return;
  const byOffset = new Map<number, InlinePart>();
  const chunks: string[] = [];
  let cursor = 0;
  for (const part of parts) {
    chunks.push(
      text.slice(cursor, part.start),
      marker.repeat(part.end - part.start),
    );
    cursor = part.end;
    byOffset.set(part.start, part);
  }
  chunks.push(text.slice(cursor));

  // Use Markdown's opaque inline-code token so emphasis, escapes and GFM
  // cannot split a part. Actual code spans never have a matching offset.
  function syntax(this: Processor) {
    const consumed = new Set<number>();
    const token: Construct = {
      tokenize(effects, ok, nok) {
        const part = byOffset.get(this.now().offset);
        if (!part) return nok;
        let left = part.end - part.start;
        effects.enter("codeText");
        effects.enter("codeTextData");
        const consume: State = (code) => {
          if (code !== marker.charCodeAt(0)) return nok(code);
          effects.consume(code);
          if (--left) return consume;
          effects.exit("codeTextData");
          effects.exit("codeText");
          consumed.add(part.start);
          return ok;
        };
        return consume;
      },
    };
    const data = this.data() as { micromarkExtensions?: Extension[] };
    data.micromarkExtensions ??= [];
    data.micromarkExtensions.push({
      text: { [marker.charCodeAt(0)]: token },
    });
    // A block construct or GFM autolink can unexpectedly claim a token
    // before inline parsing. Never expose placeholders in code or URLs.
    return () => {
      if (consumed.size !== byOffset.size) return this.parse(text);
    };
  }
  return { text: chunks.join(""), syntax, byOffset };
}
