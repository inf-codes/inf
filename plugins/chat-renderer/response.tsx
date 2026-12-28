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

// Only the provider's final display hint is eligible. Never pass an ID,
// command or arbitrary JSON from a response to an action handler.
function codexFooter(text: string) {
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
    return { provider: "codex", name: "automations", line };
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
  provider,
  ...props
}: Omit<ResponseProps, "Block" | "Patch" | "footer"> & {
  replyId?: string | number;
  provider?: string;
}) {
  return (
    <ReplyIdentity value={replyId}>
      <ChatResponse
        {...props}
        Block={ReplyBlock}
        Patch={ReplyPatch}
        footer={
          provider === "codex" && !props.streaming
            ? codexFooter(props.text)
            : undefined
        }
      />
    </ReplyIdentity>
  );
}
