import { PluginSlot } from "@inf.codes/plugin-sdk";
import type {
  ChatBlock,
  ResponseProps,
} from "@inf.codes/ui/components/chat-blocks";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { createContext, useContext } from "react";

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
      <PluginSlot
        name="blocks"
        builtin={block.name === "inf-theme" ? "settings" : block.name}
        fallback={block.fallback}
      />
    </BlockContext>
  );
}

export function AssistantResponse({
  replyId,
  ...props
}: Omit<ResponseProps, "Block"> & { replyId?: string | number }) {
  return (
    <ReplyIdentity value={replyId}>
      <ChatResponse {...props} Block={ReplyBlock} />
    </ReplyIdentity>
  );
}
