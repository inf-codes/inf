import type { Plugin } from "@inf.codes/plugin-sdk";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { lazy, memo, type ReactNode, Suspense, useMemo } from "react";
import { useMessageText } from "../chat-renderer/response";
import { QuoteSelection } from "./quote";
import { type Formula, formulas, streamingFormulas } from "./source";
import { prepare } from "./tex";

const Typeset = lazy(() => import("./typeset"));

const Equation = memo(function Equation({
  source,
  body,
  display,
}: Pick<Formula, "body" | "display"> & { source: string }) {
  const tex = prepare(body);
  if (!tex) return source;
  return (
    <Suspense fallback={source}>
      <Typeset
        key={source}
        source={source}
        body={body}
        display={display}
        tex={tex}
      />
    </Suspense>
  );
});

function inline(text: string, parse = formulas) {
  return parse(text).map(({ start, end, body, display }) => ({
    start,
    end,
    content: (
      <Equation
        key={start}
        source={text.slice(start, end)}
        body={body}
        display={display}
      />
    ),
  }));
}

const PlainText = memo(function PlainText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let previous = 0;
  for (const { start, end, content } of inline(text)) {
    parts.push(text.slice(previous, start), content);
    previous = end;
  }
  if (!previous) return text;
  parts.push(text.slice(previous));
  return parts;
});

// The slot also receives host snapshots. Only its text context matters here.
const Latex = memo(
  function Latex() {
    const message = useMessageText();
    const streaming = message?.streaming;
    const format = useMemo(() => {
      if (!streaming) return inline;
      const parse = streamingFormulas();
      return (text: string) => inline(text, parse);
    }, [streaming]);
    if (!message) return null;
    return message.plain ? (
      <PlainText text={message.text} />
    ) : (
      <ChatResponse {...message} inline={format} />
    );
  },
  () => true,
);

export default {
  id: "latex",
  optional: true,
  slot: "chat-renderer.text",
  Component: Latex,
  contributions: { "chats.widgets": QuoteSelection },
} satisfies Plugin;
