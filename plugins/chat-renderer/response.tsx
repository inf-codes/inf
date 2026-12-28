import { PluginSlot, Slot } from "@inf.codes/plugin-sdk";
import type {
  ChatBlock,
  ResponseProps,
} from "@inf.codes/ui/components/chat-blocks";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { createContext, memo, useContext } from "react";

const BlockContext = createContext<ChatBlock | null>(null);
export const ReplyIdentity = createContext<string | number | undefined>(
  undefined,
);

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

type Text = ResponseProps & { plain?: boolean };
const TextContext = createContext<Text | null>(null);

export function useMessageText() {
  return useContext(TextContext);
}

// Keep ordinary messages on the original path. A single trusted contribution
// sees the source before Markdown, without subscribing individual tokens.
export const MessageText = memo(function MessageText(props: Text) {
  const fallback = props.plain ? props.text : <ChatResponse {...props} />;
  if (!/[$\\[(]/.test(props.text)) return fallback;
  return (
    <TextContext value={props}>
      <PluginSlot name="text" builtin="latex" fallback={fallback} />
    </TextContext>
  );
});

export function AssistantResponse({
  replyId,
  ...props
}: Omit<ResponseProps, "Block"> & { replyId?: string | number }) {
  return (
    <ReplyIdentity value={replyId}>
      <MessageText {...props} Block={ReplyBlock} />
    </ReplyIdentity>
  );
}
