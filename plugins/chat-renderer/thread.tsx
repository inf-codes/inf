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
  type ReadingPosition,
  useVirtualRows,
} from "@inf.codes/ui/hooks/use-virtual-rows";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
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
import { ChatView } from "./disclosure";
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

interface HistoryProps {
  chat: ChatRow;
  dispatch: Dispatch;
  currentTurnId?: string;
  busy?: boolean;
}

interface Bookmark {
  position: ReadingPosition;
  page: Page;
}

// Only keep open reading positions, scoped to this connection. The owner
// still refreshes the latest page on every visit. Never persist chat text.
const bookmarks = new WeakMap<Dispatch, Map<string, Bookmark>>();

function messageKey(entry: Entry) {
  return entry.role === "assistant" && entry.turnId
    ? `turn-${entry.turnId}`
    : `message-${entry.id}`;
}

// A tail refresh normally repeats 19 records when a reply is saved. Reuse
// their references only after checking the complete message, never by id alone.
function refreshPage(previous: Page, incoming: Page) {
  const start = previous.messages[0]?.id;
  if (!start) return incoming;
  let changed = false;
  const messages = incoming.messages.map((entry) => {
    const old = previous.messages[entry.id - start];
    if (
      old &&
      old.id === entry.id &&
      old.role === entry.role &&
      old.turnId === entry.turnId &&
      old.text === entry.text &&
      old.createdAt === entry.createdAt &&
      old.attachments?.length === entry.attachments?.length &&
      !old.attachments?.some((file, i) => {
        const next = entry.attachments?.[i];
        return (
          file.id !== next?.id ||
          file.name !== next.name ||
          file.mimeType !== next.mimeType ||
          file.size !== next.size
        );
      })
    )
      return old;
    changed = true;
    return entry;
  });
  if (
    !changed &&
    messages.at(-1)?.id === previous.messages.at(-1)?.id &&
    (messages[0]?.id !== start || previous.hasMore === incoming.hasMore)
  )
    return previous;
  return joinPages(previous, { messages, hasMore: incoming.hasMore });
}

const MessageRow = memo(
  function MessageRow({
    entry,
    chat,
    dispatch,
    animate,
  }: {
    entry?: Entry;
    chat: ChatRow;
    dispatch: Dispatch;
    animate: boolean;
  }) {
    const message = entry && (
      <ChatEntry
        entry={entry}
        chat={chat}
        dispatch={dispatch}
        animate={animate}
      />
    );
    if (entry && (entry.role !== "assistant" || !entry.turnId)) return message;
    // The slot and its descendants stay mounted when the live turn is saved.
    return (
      <SavedReply value={entry}>
        {entry ? (
          <PluginSlot name="response" fallback={message} />
        ) : (
          <PluginSlot name="timeline" />
        )}
      </SavedReply>
    );
  },
  (previous, next) =>
    previous.entry === next.entry &&
    previous.dispatch === next.dispatch &&
    previous.animate === next.animate &&
    previous.chat.key === next.chat.key &&
    previous.chat.online === next.chat.online,
);

function useHistoryPages(chat: ChatRow, dispatch: Dispatch) {
  // A bridge can reconnect to a different device group with the same IDs.
  // Scope cached pages and reading positions like the journal and disclosures.
  const key = useContext(ChatView)?.key ?? chat.key;
  const {
    nodeId,
    item: { id, messageCount },
    online,
  } = chat;
  const [saved] = useState(() => {
    const bookmark = bookmarks.get(dispatch)?.get(key);
    if (
      online &&
      bookmark &&
      (bookmark.page.messages.at(-1)?.id ?? 0) <= messageCount
    )
      return bookmark;
  });
  const [position] = useState<ReadingPosition>(
    () => saved?.position ?? { following: true },
  );
  const [page, setPage] = useState<Page | undefined>(saved?.page);
  const latest = useRef(page);
  const disconnected = useRef(!online);
  useLayoutEffect(() => {
    latest.current = page;
    if (!online) disconnected.current = true;
  }, [page, online]);

  useLayoutEffect(() => {
    const cache = bookmarks.get(dispatch) ?? new Map<string, Bookmark>();
    bookmarks.set(dispatch, cache);
    cache.delete(key);
    return () => {
      const current = latest.current;
      if (
        !current ||
        disconnected.current ||
        position.following ||
        !position.key
      )
        return;
      if (cache.size >= 6) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
      cache.set(key, { page: current, position: { ...position } });
    };
  }, [key, dispatch, position]);
  type Status = "loading" | "ready" | "error";
  const [tail, setTail] = useState<Status>("loading");
  const [older, setOlder] = useState<Status>("ready");
  // A turn can finish while a previous page is in flight. Only supersede
  // requests for the same end of this conversation.
  const request = useRef({ tail: 0, older: 0 });
  const load = useCallback(
    async (before?: number) => {
      const end = before ? "older" : "tail";
      const setStatus = before ? setOlder : setTail;
      const current = ++request.current[end];
      setStatus("loading");
      try {
        const result = await dispatch(nodeId, {
          plugin: "chats",
          action: "messages",
          payload: before ? { id, before } : { id },
        });
        if (current !== request.current[end]) return;
        const incoming = readPage(result);
        const refresh = disconnected.current;
        disconnected.current = false;
        setPage((previous) => {
          if (!previous || refresh) return incoming;
          if (before && before !== previous.messages[0]?.id) return previous;
          return before
            ? joinPages(incoming, previous)
            : refreshPage(previous, incoming);
        });
        setStatus("ready");
      } catch {
        if (current === request.current[end]) setStatus("error");
      }
    },
    [nodeId, id, dispatch],
  );

  useLayoutEffect(() => {
    const requests = request.current;
    if (!online) setOlder("ready");
    return () => {
      requests.tail++;
      requests.older++;
    };
  }, [online]);

  useEffect(() => {
    let mounted = true;
    if (online && messageCount > 0)
      queueMicrotask(() => {
        if (mounted) void load();
      });
    return () => {
      mounted = false;
      request.current.tail++;
    };
  }, [load, messageCount, online, chat.item.updatedAt]);

  return { position, page, load, tail, older };
}

function HistoryView({
  chat,
  dispatch,
  currentTurnId,
  busy = false,
}: HistoryProps) {
  const { t } = useTranslation("chat-renderer");
  const {
    item: { messageCount },
    online,
  } = chat;
  const { position, page, load, tail, older } = useHistoryPages(chat, dispatch);
  const viewport = useRef<HTMLElement>(null);
  const initialCount = useRef(messageCount);
  const { items, keys, lastReply, live } = useMemo(() => {
    const messages = page?.messages ?? [];
    let lastReply: string | undefined;
    const items: { id: string; from: Entry["role"]; text?: string }[] =
      messages.map((entry) => {
        if (entry.role === "assistant") lastReply = entry.turnId;
        return { id: messageKey(entry), from: entry.role, text: entry.text };
      });
    const live =
      currentTurnId && currentTurnId !== lastReply
        ? `turn-${currentTurnId}`
        : undefined;
    if (live) items.push({ id: live, from: "assistant" });
    return { items, keys: items.map((item) => item.id), lastReply, live };
  }, [page, currentTurnId]);
  const window = useVirtualRows({
    keys,
    viewport,
    estimate: 100,
    follow: true,
    position,
    pin: live,
  });
  if (!messageCount && !busy) return <EmptyChat />;
  const { rows, after } = window.slice();
  return (
    <MessageScroller
      viewportRef={viewport}
      label={t("messages")}
      busy={busy || older === "loading"}
      history={{ items, ...window }}
      viewportProps={{ tabIndex: 0 }}
      contentProps={{ "aria-live": window.following ? "polite" : "off" }}
      className="chat-history min-h-0 flex-1"
      viewportClassName="chat-viewport px-(--chat-gutter) py-6"
      railClassName="w-[min(2rem,max(var(--chat-gutter),(100%-var(--container-3xl))/2))]"
      contentClassName="mx-auto min-h-full w-full max-w-3xl space-y-5"
    >
      {page?.hasMore && online && (
        <div className="text-center">
          <Button
            size="sm"
            variant="ghost"
            className="min-h-10 text-(length:--text-ui) text-muted-foreground sm:min-h-8"
            disabled={tail !== "ready" || older !== "ready"}
            onClick={() => void load(page.messages[0]?.id)}
          >
            {t(older === "loading" ? "loading" : "earlier")}
          </Button>
        </div>
      )}

      {!page && (!online || tail === "loading") && !busy ? (
        <p
          role="status"
          className="py-12 text-center text-sm text-muted-foreground"
        >
          {t(online ? "loading" : "offlineHistory")}
        </p>
      ) : null}
      {online && (tail === "error" || older === "error") && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-center gap-2 text-(length:--text-ui)"
        >
          {t("readError")}
          <Button
            variant="outline"
            onClick={() =>
              void load(tail === "error" ? undefined : page?.messages[0]?.id)
            }
          >
            {t("retry")}
          </Button>
        </div>
      )}

      <MessageGroup
        ref={window.root}
        className="gap-0"
        style={{ paddingBottom: after }}
      >
        <LastReply value={lastReply}>
          <ol className="flex flex-col [&>[data-from=user]+[data-from=user]_[data-slot=message-bubble-content]]:rounded-se-md [&>[data-from=assistant]+[data-from=assistant]_[data-slot=message-bubble-content]]:rounded-ss-md">
            {rows.map(({ index, before }) => {
              const item = items[index];
              const entry = page?.messages[index];
              return (
                <li
                  key={item.id}
                  ref={window.measure}
                  data-virtual-row={index}
                  data-from={item.from}
                  data-live-reply={!entry || undefined}
                  aria-posinset={index + 1}
                  aria-setsize={items.length}
                  className={index === items.length - 1 ? undefined : "pb-4"}
                  style={{ marginTop: before }}
                >
                  <MessageRow
                    entry={entry}
                    chat={chat}
                    dispatch={dispatch}
                    animate={!!entry && entry.id > initialCount.current}
                  />
                </li>
              );
            })}
          </ol>
          {!currentTurnId && <PluginSlot name="timeline" />}
        </LastReply>
      </MessageGroup>
    </MessageScroller>
  );
}
export const History = memo(
  HistoryView,
  (previous, next) =>
    previous.dispatch === next.dispatch &&
    previous.currentTurnId === next.currentTurnId &&
    previous.busy === next.busy &&
    previous.chat.key === next.chat.key &&
    previous.chat.online === next.chat.online &&
    previous.chat.item.messageCount === next.chat.item.messageCount &&
    previous.chat.item.updatedAt === next.chat.item.updatedAt,
);
