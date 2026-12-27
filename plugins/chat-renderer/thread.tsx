import { useTranslation } from "@inf.codes/i18n";
import { type Dispatch, PluginSlot } from "@inf.codes/plugin-sdk";
import {
  Message,
  MessageBubble,
  MessageBubbleContent,
  MessageContent,
  MessageGroup,
  MessageScroller,
} from "@inf.codes/ui/agents/message";
import { StreamingResponse } from "@inf.codes/ui/agents/streaming-response";
import { Button } from "@inf.codes/ui/components/button";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Mascot } from "../chats/mascot";
import {
  type ChatRow,
  type Message as Entry,
  joinPages,
  LastReply,
  type Page,
  readPage,
  SavedReply,
} from "../chats/model";
import { AnnotatedText, HistoryFiles } from "./attachments";
import { AssistantResponse } from "./response";

export function EmptyChat() {
  return (
    <div className="empty-chat ui-reveal flex min-h-0 flex-1 select-none items-center justify-center text-foreground [container-type:size]">
      <span
        aria-hidden="true"
        className="relative flex h-10 sm:h-12 [@container_(height<4rem)]:hidden"
      >
        <span className="inf-wordmark h-full [clip-path:inset(0_0_0_55%)]" />
        <Mascot />
      </span>
      <span className="sr-only">inf.codes</span>
    </div>
  );
}

function ChatEntry({
  entry,
  animate,
  chat,
  dispatch,
}: {
  entry: Entry;
  animate: boolean;
  chat: ChatRow;
  dispatch: Dispatch;
}) {
  const { t } = useTranslation("chat-renderer");
  const { text, role } = entry;
  const mine = role === "user";
  return (
    <Message
      from={role}
      animateIn={animate}
      className="[overflow-wrap:anywhere]"
    >
      <MessageContent>
        <span className="sr-only">{t(role)}</span>
        {mine ? (
          <>
            {entry.attachments?.length ? (
              <HistoryFiles chat={chat} dispatch={dispatch} entry={entry} />
            ) : null}
            {text && (
              <MessageBubble variant="soft" animateIn={false}>
                <MessageBubbleContent
                  dir="auto"
                  className="whitespace-pre-wrap max-sm:max-w-full"
                >
                  <AnnotatedText entry={entry} />
                </MessageBubbleContent>
              </MessageBubble>
            )}
          </>
        ) : (
          <StreamingResponse status="complete" announce={false} copyText={text}>
            <AssistantResponse replyId={entry.id} text={text} />
          </StreamingResponse>
        )}
      </MessageContent>
    </Message>
  );
}

export const History = memo(function History({
  chat,
  dispatch,
  currentTurnId,
  busy = false,
}: {
  chat: ChatRow;
  dispatch: Dispatch;
  currentTurnId?: string;
  busy?: boolean;
}) {
  const { t } = useTranslation("chat-renderer");
  const {
    nodeId,
    item: { id, messageCount },
    online,
  } = chat;
  const [page, setPage] = useState<Page>();
  const [status, setStatus] = useState<
    "loading" | "earlier" | "ready" | "error"
  >("loading");
  const request = useRef(0);
  const viewport = useRef<HTMLElement>(null);
  const initialCount = useRef(messageCount);
  const anchor = useRef<number | null>(null);
  const load = useCallback(
    async (before?: number) => {
      const current = ++request.current;
      setStatus(before ? "earlier" : "loading");
      try {
        const result = await dispatch(nodeId, {
          plugin: "chats",
          action: "messages",
          payload: before ? { id, before } : { id },
        });
        if (current !== request.current) return;
        const incoming = readPage(result);
        const box = viewport.current;
        anchor.current =
          before && box ? box.scrollHeight - box.scrollTop : null;
        setPage((previous) => {
          if (!previous) return incoming;
          return before
            ? joinPages(incoming, previous)
            : joinPages(previous, incoming);
        });
        setStatus("ready");
      } catch {
        if (current === request.current) setStatus("error");
      }
    },
    [nodeId, id, dispatch],
  );

  useEffect(() => {
    let mounted = true;
    if (online && messageCount > 0)
      queueMicrotask(() => {
        if (mounted) void load();
      });
    return () => {
      mounted = false;
      request.current++;
    };
  }, [load, messageCount, online]);

  useLayoutEffect(() => {
    const box = viewport.current;
    if (page && box && anchor.current !== null) {
      box.scrollTop = box.scrollHeight - anchor.current;
      anchor.current = null;
    }
  }, [page]);

  if (!messageCount && !busy) return <EmptyChat />;
  const messages = page?.messages ?? [];
  const lastReply = messages
    .filter((entry) => entry.role === "assistant")
    .at(-1)?.turnId;
  // Keep the live reply mounted when it becomes a saved message. Its image
  // download, reveal animation and any open preview belong to the same turn.
  const entries = messages.map((entry) => {
    const message = (
      <ChatEntry
        key={entry.id}
        entry={entry}
        chat={chat}
        dispatch={dispatch}
        animate={entry.id > initialCount.current}
      />
    );
    return entry.role === "assistant" && entry.turnId ? (
      <SavedReply key={`turn-${entry.turnId}`} value={entry}>
        <PluginSlot name="response" fallback={message} />
      </SavedReply>
    ) : (
      message
    );
  });
  if (!currentTurnId || currentTurnId !== lastReply) {
    entries.push(
      <SavedReply key={`turn-${currentTurnId}`} value={undefined}>
        <PluginSlot name="timeline" />
      </SavedReply>,
    );
  }
  return (
    <MessageScroller
      viewportRef={viewport}
      label={t("messages")}
      busy={busy || status === "earlier"}
      navigation="rail"
      className="chat-history min-h-0 flex-1"
      viewportClassName="chat-viewport px-(--chat-gutter) py-6"
      contentClassName="mx-auto min-h-full w-full max-w-3xl space-y-5"
    >
      {page?.hasMore && online && (
        <div className="text-center">
          <Button
            size="sm"
            variant="ghost"
            className="min-h-10 text-(length:--text-ui) text-muted-foreground sm:min-h-8"
            disabled={status !== "ready"}
            onClick={() => void load(page.messages[0]?.id)}
          >
            {t(status === "earlier" ? "loading" : "earlier")}
          </Button>
        </div>
      )}

      {!page && (!online || status === "loading") && !busy ? (
        <p
          role="status"
          className="py-12 text-center text-sm text-muted-foreground"
        >
          {t(online ? "loading" : "offlineHistory")}
        </p>
      ) : null}
      {online && status === "error" && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-center gap-2 text-(length:--text-ui)"
        >
          {t("readError")}
          <Button variant="outline" onClick={() => void load()}>
            {t("retry")}
          </Button>
        </div>
      )}

      <MessageGroup spacing="default">
        <LastReply value={lastReply}>{entries}</LastReply>
      </MessageGroup>
    </MessageScroller>
  );
});
