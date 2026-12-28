import { PluginSlot } from "@inf.codes/plugin-sdk";
import { FileDiff } from "@inf.codes/ui/agents/file-diff";
import type {
  ChatBlock,
  ChatPatch,
  ResponseProps,
} from "@inf.codes/ui/components/chat-blocks";
import { ChatResponse } from "@inf.codes/ui/components/chat-response";
import { createContext, useContext } from "react";
import { ReplyIdentity, useDisclosure } from "./disclosure";

export { ReplyIdentity };

const BlockContext = createContext<ChatBlock | null>(null);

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
      <ChatResponse {...props} Block={ReplyBlock} Patch={ReplyPatch} />
    </ReplyIdentity>
  );
}
