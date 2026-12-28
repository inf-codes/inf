import type { Plugin } from "@inf.codes/plugin-sdk";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { memo, useMemo, useSyncExternalStore } from "react";
import { PlainText, useMessageText } from "../chat-renderer/response";
import { QuoteSelection } from "./quote";
import { type Formula, formulas, streamingFormulas } from "./source";
import { prepare } from "./tex";

// A Suspense reveal can outlast the local import by several hundred ms.
// Only waiting equations should update when the shared renderer arrives.
let renderer: typeof import("./typeset").default | undefined;
let loading: Promise<void> | undefined;
const snapshot = () => renderer;
const idle = () => () => {};

function load(ready: () => void) {
  if (renderer) return idle();
  let mounted = true;
  loading ??= import("./typeset").then(
    (module) => {
      renderer = module.default;
    },
    () => {
      // Keep the readable source. A later mount may retry the local import.
      loading = undefined;
    },
  );
  void loading.then(() => {
    if (mounted) ready();
  });
  return () => {
    mounted = false;
  };
}

const Equation = memo(function Equation({
  source,
  body,
  display,
}: Pick<Formula, "body" | "display"> & { source: string }) {
  const tex = prepare(body);
  const fallback = <span className="whitespace-pre-wrap">{source}</span>;
  const Typeset = useSyncExternalStore(tex ? load : idle, snapshot, snapshot);
  if (!tex || !Typeset) return fallback;
  return (
    <Typeset
      key={source}
      fallback={fallback}
      body={body}
      display={display}
      tex={tex}
    />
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
