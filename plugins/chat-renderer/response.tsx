import { PluginSlot, Slot } from "@inf.codes/plugin-sdk";
import { FileDiff } from "@inf.codes/ui/agents/file-diff";
import type {
  ChatBlock,
  ChatPatch,
  ResponseProps,
} from "@inf.codes/ui/components/chat-blocks";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import type { InlinePart } from "@inf.codes/ui/lib/inline-markdown";
import { createContext, memo, type ReactNode, useContext } from "react";
import { ReplyIdentity, useDisclosure } from "./disclosure";

export { ReplyIdentity };

const BlockContext = createContext<ChatBlock | null>(null);

export function useReplyBlock() {
  return useContext(BlockContext);
}

function ReplyBlock(block: ChatBlock) {
  return (
    <BlockContext value={block}>
      <Slot
        name="chat-renderer.blocks"
        builtin={block.name === "inf-theme" ? "settings" : block.name}
        fallback={block.fallback}
      />
    </BlockContext>
  );
}

type Text = ResponseProps & {
  plain?: boolean;
  annotations?: readonly InlinePart[];
};
const TextContext = createContext<Text | null>(null);

export function useMessageText() {
  return useContext(TextContext);
}

// Scan the whole message so a file reference cannot split a code span.
// The original numbered chips take priority over any overlapping range.
export const PlainText = memo(function PlainText({
  text,
  annotations,
  inline,
}: Text) {
  const spans = inline?.(text) ?? [];
  const parts = annotations?.length
    ? [
        ...annotations,
        ...spans.filter(
          ({ start, end }) =>
            !annotations.some(
              (label) => start < label.end && end > label.start,
            ),
        ),
      ].sort((a, b) => a.start - b.start)
    : spans;
  if (!parts.length) return text;
  let previous = 0;
  const nodes: ReactNode[] = [];
  for (const { start, end, content } of parts) {
    nodes.push(text.slice(previous, start), content);
    previous = end;
  }
  nodes.push(text.slice(previous));
  return nodes;
});

// Keep ordinary messages on the original path. A single trusted contribution
// sees the source before Markdown, without subscribing individual tokens.
export const MessageText = memo(function MessageText(props: Text) {
  const fallback = props.plain ? (
    <PlainText {...props} />
  ) : (
    <ChatResponse {...props} />
  );
  if (!/[$\\[(]/.test(props.text)) return fallback;
  return (
    <TextContext value={props}>
      <PluginSlot name="text" builtin="latex" fallback={fallback} />
    </TextContext>
  );
});

// Only the provider's final display hint is eligible. Never pass an ID,
// command or arbitrary JSON from a response to an action handler.
export function codexFooter(text: string) {
  if (!text.includes("display_automation")) return;
  const end = text.trimEnd();
  const line = end.slice(end.lastIndexOf("\n") + 1);
  if (line.length > 512) return;
  const payload =
    /^\ue200genui\ue202(.+)\ue201$/.exec(line)?.[1] ??
    /^genui[ \t]+(.+)$/.exec(line)?.[1];
  if (
    payload &&
    /^\{\s*"display_automation"\s*:\s*\{\s*"automation_id"\s*:\s*"Automation_[a-zA-Z0-9_-]+"\s*\}\s*\}$/.test(
      payload,
    )
  ) {
    return {
      provider: "codex",
      name: "automations",
      line,
      offset: end.length - line.length,
    };
  }
}

function ReplyPatch({ offset, ...props }: ChatPatch) {
  const disclosure = useDisclosure(
    offset === undefined ? undefined : `patch:${offset}`,
  );
  return <FileDiff {...props} {...disclosure} />;
}

export function AssistantResponse({
  replyId,
  ...props
}: Omit<ResponseProps, "Block" | "Patch"> & { replyId?: string | number }) {
  return (
    <ReplyIdentity value={replyId}>
      <MessageText {...props} Block={ReplyBlock} Patch={ReplyPatch} />
    </ReplyIdentity>
  );
}
