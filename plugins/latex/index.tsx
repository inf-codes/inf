import type { Plugin } from "@inf.codes/plugin-sdk";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { lazy, memo, Suspense, useMemo } from "react";
import { PlainText, useMessageText } from "../chat-renderer/response";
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
  const fallback = <span className="whitespace-pre-wrap">{source}</span>;
  if (!tex) return fallback;
  return (
    <Suspense fallback={fallback}>
      <Typeset
        key={source}
        fallback={fallback}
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
      <PlainText {...message} inline={format} />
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
