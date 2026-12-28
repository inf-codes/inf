import { useTranslation } from "@inf.codes/i18n";
import {
  isObject,
  type Plugin,
  type PluginContext,
  PluginSlot,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { ChatLocale } from "@inf.codes/ui/components/chat-locale";
import { ArchiveRestore } from "@inf.codes/ui/components/icons";
import { type ReactNode, useContext, useRef, useState } from "react";
import { AgentPanel, useTurnAgents } from "../chat-renderer/subagents";
import type { ChatRow } from "../chats/model";
import { DraftContext, useChatComposer, useChatSurface } from "../chats/model";
import { Composer } from "./composer";
import { ChatContextMeter } from "./context-meter";
import { Steer, Submit } from "./controls";

function ArchivedChat({ chat }: { chat: ChatRow }) {
  const { t } = useTranslation("chat-composer");
  const [status, setStatus] = useState<
    "idle" | "pending" | "unknown" | "failed"
  >("idle");
  const pending = useRef(false);
  async function restore() {
    if (pending.current || !chat.online) return;
    pending.current = true;
    setStatus("pending");
    try {
      const result = await chat.call("archive", {
        id: chat.item.id,
        archived: false,
      });
      if (
        !isObject(result) ||
        result.id !== chat.item.id ||
        result.archived !== false
      )
        setStatus("unknown");
      else setStatus("idle");
    } catch (reason) {
      setStatus(reason === "outcome_unknown" ? "unknown" : "failed");
    } finally {
      pending.current = false;
    }
  }
  return (
    <div className="mx-auto mb-3 flex max-w-full shrink-0 flex-wrap items-center justify-center gap-2 px-4 text-(length:--text-ui) text-muted-foreground">
      <span>{t("archived")}</span>
      <Button
        size="sm"
        variant="outline"
        type="button"
        disabled={!chat.online || status === "pending"}
        onClick={() => void restore()}
      >
        <ArchiveRestore aria-hidden="true" />
        {t("restore")}
      </Button>
      {(status === "failed" || status === "unknown") && (
        <p role="alert">
          {t(status === "failed" ? "restoreFailed" : "uncertain")}
        </p>
      )}
    </div>
  );
}

function DraftComposer({
  dispatch,
  agentPanel,
}: Pick<PluginContext, "dispatch"> & { agentPanel?: ReactNode }) {
  const draft = useContext(DraftContext);
  const { nodeId, online, projectId, id } = useChatComposer();
  const { delivery: display } = useChatSurface();
  if (!draft) throw Error("Missing chat draft");
  const { delivery, selected, ...props } = draft;
  return (
    <Composer
      key={selected ? JSON.stringify([selected.nodeId, selected.id]) : "new"}
      dispatch={dispatch}
      projectId={projectId}
      chatId={id}
      nodeId={nodeId}
      online={online}
      selector={delivery?.selector}
      mode={delivery?.mode ?? display?.mode}
      commands={delivery?.commands}
      agentPanel={agentPanel}
      {...props}
    />
  );
}

function ChatComposer(context: PluginContext) {
  const { i18n } = useTranslation("chat-composer");
  const { chat } = useChatSurface();
  const agents = useTurnAgents(context);
  if (chat?.item.archived)
    return (
      <>
        {agents && (
          <div className="mx-auto max-h-[35%] w-[calc(100%-2*var(--chat-gutter))] max-w-3xl overflow-auto">
            <AgentPanel key={agents.turnId} {...agents} />
          </div>
        )}
        <ArchivedChat key={chat.key} chat={chat} />
      </>
    );
  return (
    <ChatLocale locale={i18n.language}>
      <DraftComposer
        dispatch={context.dispatch}
        agentPanel={
          agents && (
            <AgentPanel key={agents.turnId} {...agents}>
              <PluginSlot name="context" />
            </AgentPanel>
          )
        }
      />
    </ChatLocale>
  );
}

export default {
  id: "chat-composer",
  slot: "chats.composer",
  Component: ChatComposer,
  contributions: {
    "chat-composer.context": ChatContextMeter,
    "chat-composer.submit": Submit,
    "chat-composer.steer": Steer,
  },
} satisfies Plugin;
