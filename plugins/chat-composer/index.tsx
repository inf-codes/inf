import { useTranslation } from "@inf.codes/i18n";
import {
  isObject,
  type Plugin,
  type PluginContext,
  Slot,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { ChatLocale } from "@inf.codes/ui/components/chat-locale";
import { ArchiveRestore } from "@inf.codes/ui/components/icons";
import { useRef, useState } from "react";
import { AgentPanel, useTurnAgents } from "../chat-renderer/subagents";
import type { ChatRow } from "../chats/model";
import {
  useChatComposer,
  useChatSurface,
  useDraftSurface,
} from "../chats/model";
import { Composer } from "./composer";
import { ChatContextMeter } from "./context-meter";
import { NoticeTarget, Steer, Submit } from "./controls";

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

function DraftComposer({ dispatch }: Pick<PluginContext, "dispatch">) {
  const draft = useDraftSurface();
  const { nodeId, online, projectId, id } = useChatComposer();
  const { delivery: display } = useChatSurface();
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
      {...props}
    />
  );
}

// Keep the panel stack mounted across draft changes. One border box
// covers the visible extent even when its contents scroll independently.
function measureComposer(composer: HTMLDivElement | null) {
  const pane = composer?.parentElement;
  if (!composer || !pane) return;
  const observer = new ResizeObserver(([entry]) => {
    if (!entry) return;
    const height = entry.borderBoxSize[0]?.blockSize ?? composer.offsetHeight;
    // Covered chats report zero. Retain the last inset until visible again.
    const inset = `${height}px`;
    if (
      height > 0 &&
      pane.style.getPropertyValue("--composer-height") !== inset
    )
      pane.style.setProperty("--composer-height", inset);
  });
  observer.observe(composer, { box: "border-box" });
  return () => {
    observer.disconnect();
    pane.style.removeProperty("--composer-height");
  };
}

function ChatComposer(context: PluginContext) {
  const { i18n } = useTranslation("chat-composer");
  const { chat, selected } = useChatSurface();
  const agents = useTurnAgents(context);
  const [widgets, setWidgets] = useState<HTMLDivElement | null>(null);
  const panels = (
    <div
      ref={setWidgets}
      data-chat-widgets=""
      className="pointer-events-auto relative mx-auto w-full max-w-(--measure) space-y-2 overflow-y-auto overscroll-contain empty:hidden has-[[data-secret-panel]]:scroll-pb-16"
    >
      <Slot name="chats.widgets" />
      {agents && <AgentPanel key={agents.turnId} {...agents} />}
    </div>
  );
  if (chat?.item.archived)
    return (
      <>
        <div className="max-h-[35%] overflow-auto px-(--chat-gutter)">
          {panels}
        </div>
        <ArchivedChat key={chat.key} chat={chat} />
      </>
    );
  return (
    <ChatLocale locale={i18n.language}>
      <div
        ref={selected ? measureComposer : undefined}
        data-chat-composer=""
        data-new-chat={selected ? undefined : ""}
        className="pointer-events-none relative shrink-0 bg-linear-to-t from-background from-[0.75rem] to-transparent to-[3.5rem] px-(--chat-gutter) pb-1 text-(length:--text-ui) sm:pb-2"
      >
        {panels}
        <NoticeTarget value={widgets}>
          <DraftComposer dispatch={context.dispatch} />
        </NoticeTarget>
      </div>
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
