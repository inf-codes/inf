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
  messagePageSize,
  type Page,
  readPage,
  SavedReply,
} from "../chats/model";
import { AnnotatedText, HistoryFiles } from "./attachments";
import { ChatView } from "./disclosure";
import { IncomingMessage } from "./incoming";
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
  deliveryScope: string;
  dispatch: Dispatch;
  currentTurnId?: string;
  busy?: boolean;
}

interface HistoryVersion {
  connection?: object;
  count: number;
  updatedAt: number;
}

interface Bookmark extends HistoryVersion {
  position: ReadingPosition;
  page: Page;
}

// Only keep open reading positions, scoped to this connection. The owner
// still refreshes the latest page on every visit. Never persist chat text.
const bookmarks = new WeakMap<Dispatch, Map<string, Bookmark>>();

function messageKey(entry: Entry) {
  if (entry.origin)
    return JSON.stringify([
      "incoming",
      entry.id,
      entry.turnId,
      entry.createdAt,
      entry.origin.senderId,
      entry.origin.taskId,
    ]);
  return entry.role === "assistant" && entry.turnId
    ? `turn-${entry.turnId}`
    : `message-${entry.id}`;
}

// A tail refresh normally repeats 19 records when a reply is saved. Reuse
// their references only after checking the complete message, never by id alone.
function refreshPage(previous: Page, incoming: Page, keepPosition: boolean) {
  const start = previous.messages[0]?.id;
  const end = previous.messages.at(-1)?.id ?? 0;
  if (!start) return incoming;
  let changed = false;
  const messages = incoming.messages.map((entry) => {
    const old =
      previous.messages[previous.messages.length - 1 - (end - entry.id)];
    if (
      old &&
      old.id === entry.id &&
      old.role === entry.role &&
      old.turnId === entry.turnId &&
      old.hasControl === entry.hasControl &&
      old.origin?.taskId === entry.origin?.taskId &&
      old.origin?.senderId === entry.origin?.senderId &&
      old.origin?.title === entry.origin?.title &&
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
  const next = { messages, hasMore: incoming.hasMore };
  return keepPosition ? ranges(previous, next) : joinPages(previous, next);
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
        {entry?.hasControl && (
          <PluginSlot name="control" builtin="inf-control" />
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

// The last page and the page around a saved reading position may be
// disjoint. Never infer that their adjacent array entries are consecutive.
function ranges(earlier: Page, later: Page): Page {
  const end = earlier.messages.at(-1);
  const start = later.messages[0];
  return end && start && end.id + 1 < start.id
    ? {
        messages: [...earlier.messages, ...later.messages],
        hasMore: earlier.hasMore,
      }
    : joinPages(earlier, later);
}

type ReadPage = (before?: number, limit?: number) => Promise<Page>;

// The owner pages backwards and may shorten a batch to fit the byte limit.
// A second, tightly bounded read always includes the first requested row.
async function around(
  read: ReadPage,
  id: number,
  before: number,
  forward = false,
) {
  let page = await read(before, forward ? before - id : undefined);
  if ((page.messages[0]?.id ?? Infinity) > id && before > id + 1)
    page = await read(id + 1, forward ? 1 : undefined);
  if (!page.messages.some((entry) => entry.id === id))
    throw new Error("Missing history anchor");
  return page;
}

async function restorePosition(read: ReadPage, tail: Page, previous: Bookmark) {
  const anchor =
    !previous.position.following &&
    previous.page.messages.find(
      (entry) => messageKey(entry) === previous.position.key,
    );
  let page = tail;
  const first = tail.messages[0]?.id;
  if (anchor && first && anchor.id < first && tail.hasMore) {
    const earlier = await around(
      read,
      anchor.id,
      Math.min(first, anchor.id + 1 + Math.floor(messagePageSize / 2)),
    );
    page = ranges(earlier, tail);
  }
  // An undo may remove the anchor. In that case follow the new end.
  const target =
    anchor && page.messages.find((entry) => entry.id === anchor.id);
  const position = target
    ? { ...previous.position, key: messageKey(target) }
    : { following: true };
  return { page, position };
}

interface Cursor {
  before: number;
  after?: number;
}

function insertPage(
  page: Page,
  incoming: Page,
  { before, after }: Cursor,
): Page {
  if (!after)
    return page.messages[0]?.id === before ? joinPages(incoming, page) : page;
  const index = page.messages.findIndex((entry) => entry.id === before);
  if (page.messages[index - 1]?.id !== after) return page;
  // A short gap can overlap the left page. Keep existing row identities.
  const rows = incoming.messages.filter(({ id }) => id > after && id < before);
  return {
    ...page,
    messages: [
      ...page.messages.slice(0, index),
      ...rows,
      ...page.messages.slice(index),
    ],
  };
}

function sameVersion(saved: HistoryVersion, version: HistoryVersion) {
  return (
    saved.connection === version.connection &&
    saved.count === version.count &&
    saved.updatedAt === version.updatedAt
  );
}

function useHistoryPages(chat: ChatRow, dispatch: Dispatch) {
  const view = useContext(ChatView);
  const key = view?.key ?? chat.key;
  const connection = view?.connection;
  const {
    nodeId,
    item: { id, messageCount, updatedAt },
    online,
  } = chat;
  const version = useMemo(
    () => ({ connection, count: messageCount, updatedAt }),
    [connection, messageCount, updatedAt],
  );
  const latest = useRef(bookmarks.get(dispatch)?.get(key));
  const [record, setRecord] = useState<Bookmark | undefined>(() => {
    const saved = latest.current;
    return saved && online && sameVersion(saved, version) ? saved : undefined;
  });
  // A normal append need not hide a conversation being read. After a
  // reconnect, rollback or replacement, withhold unverified rows and actions.
  const page =
    record &&
    online &&
    record.connection === connection &&
    (record.count < messageCount || sameVersion(record, version))
      ? record.page
      : undefined;
  const [placeholder] = useState<ReadingPosition>(() => ({ following: true }));
  useLayoutEffect(() => {
    if (page) latest.current = record;
    else if (record) setRecord(undefined);
  }, [record, page]);

  useLayoutEffect(() => {
    const cache = bookmarks.get(dispatch) ?? new Map<string, Bookmark>();
    bookmarks.set(dispatch, cache);
    cache.delete(key);
    return () => {
      const current = latest.current;
      if (!current || current.position.following || !current.position.key)
        return;
      if (cache.size >= 6) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
      cache.set(key, { ...current, position: { ...current.position } });
    };
  }, [key, dispatch]);

  type Status = "loading" | "ready" | "error";
  const [tail, setTail] = useState<Status>("loading");
  const [older, setOlder] = useState<Status>("ready");
  // An append can refresh the tail while a previous page is in flight.
  // Invalidate both reads only when this reading window is no longer valid.
  const request = useRef({ tail: 0, older: 0 });
  const missing = !page;
  const restoring = useRef(missing);
  const [cursor, setCursor] = useState<Cursor>();
  const load = useCallback(
    async (cursor?: Cursor, beforeInsert?: () => void) => {
      const end = cursor ? "older" : "tail";
      const setStatus = cursor ? setOlder : setTail;
      const token = ++request.current[end];
      if (cursor) setCursor(cursor);
      const read = async (before?: number, limit?: number) => {
        const result = await dispatch(nodeId, {
          plugin: "chats",
          action: "messages",
          payload: before ? { id, before, ...(limit && { limit }) } : { id },
        });
        if (token !== request.current[end])
          throw new Error("Superseded history read");
        return readPage(result);
      };
      setStatus("loading");
      try {
        if (cursor) {
          const { before, after } = cursor;
          const incoming = after
            ? await around(
                read,
                after + 1,
                Math.min(before, after + 1 + messagePageSize),
                true,
              )
            : await read(before);
          if (token !== request.current[end]) return;
          if (!after && incoming.messages.at(-1)?.id !== before - 1)
            throw new Error("History changed");
          beforeInsert?.();
          setRecord(
            (old) =>
              old && { ...old, page: insertPage(old.page, incoming, cursor) },
          );
        } else {
          const incoming = await read();
          if (token !== request.current[end]) return;
          if (restoring.current) {
            const fresh = latest.current
              ? await restorePosition(read, incoming, latest.current)
              : { page: incoming, position: { following: true } };
            if (token !== request.current[end]) return;
            setRecord({ ...version, ...fresh });
          } else {
            setRecord((old) => {
              if (!old) return old;
              const next = refreshPage(
                old.page,
                incoming,
                !old.position.following,
              );
              return next === old.page && sameVersion(old, version)
                ? old
                : { ...version, page: next, position: old.position };
            });
          }
        }
        setStatus("ready");
      } catch {
        if (token === request.current[end]) setStatus("error");
      }
    },
    [nodeId, id, dispatch, version],
  );
  useLayoutEffect(() => {
    const requests = request.current;
    return () => {
      requests.tail++;
      requests.older++;
    };
  }, [online, key, dispatch]);
  useLayoutEffect(() => {
    const requests = request.current;
    restoring.current = missing;
    if (missing) {
      requests.older++;
      setOlder("ready");
    }
    return () => {
      requests.tail++;
    };
  }, [version, missing]);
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
  }, [load, messageCount, online]);
  return {
    journalScope: view?.journalScope,
    position: page && record ? record.position : placeholder,
    page,
    load,
    tail,
    older,
    cursor,
  };
}

function HistoryView({
  chat,
  deliveryScope,
  dispatch,
  currentTurnId,
  busy = false,
}: HistoryProps) {
  const { t } = useTranslation("chat-renderer");
  const {
    item: { messageCount },
    online,
  } = chat;
  const { journalScope, position, page, load, tail, older, cursor } =
    useHistoryPages(chat, dispatch);
  const viewport = useRef<HTMLElement>(null);
  const initialCount = useRef(messageCount);
  // Keep gestures through row virtualization, but only for this visit to
  // the chat. Deliveries in the same task may have identical senders.
  const [opened, setOpened] = useState<{
    dispatch: Dispatch;
    deliveryScope: string;
    ids: Set<string>;
  }>();
  const expanded =
    opened?.dispatch === dispatch && opened.deliveryScope === deliveryScope
      ? opened.ids
      : undefined;
  // Forget a retired installation even if the previous catalog returns
  // before the reader opens a message in the new one.
  useLayoutEffect(() => {
    if (opened && !expanded) setOpened(undefined);
  }, [opened, expanded]);
  const { items, keys, lastReply, live } = useMemo(() => {
    const messages = page?.messages ?? [];
    let lastReply: string | undefined;
    const items: {
      id: string;
      from: Entry["role"] | "incoming";
      text?: string;
    }[] = messages.map((entry) => {
      const id = messageKey(entry);
      if (entry.origin)
        return {
          id,
          from: "incoming",
          text: `${t("fromChat")} ${entry.origin.title}`,
        };
      if (entry.role === "assistant") lastReply = entry.turnId;
      return { id, from: entry.role, text: entry.text };
    });
    const live =
      currentTurnId && currentTurnId !== lastReply
        ? `turn-${currentTurnId}`
        : undefined;
    if (live) items.push({ id: live, from: "assistant" });
    return { items, keys: items.map((item) => item.id), lastReply, live };
  }, [page, currentTurnId, t]);
  const window = useVirtualRows({
    keys,
    viewport,
    estimate: 100,
    follow: true,
    position,
    pin: live,
  });
  function toggle(id: string, trigger: HTMLButtonElement) {
    window.anchorToggle(trigger);
    const ids = new Set(expanded);
    if (!ids.delete(id)) ids.add(id);
    setOpened(ids.size ? { dispatch, deliveryScope, ids } : undefined);
  }
  if (!messageCount && !busy) return <EmptyChat />;
  const { rows, after } = window.slice();
  const loading = tail !== "ready" || older === "loading";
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
      railClassName="w-[clamp(24px,max(var(--chat-gutter),(100%-var(--measure))/2),32px)]"
      contentClassName="mx-auto min-h-full w-full max-w-(--measure) space-y-5"
    >
      {page?.hasMore && online && (
        <div className="text-center">
          <Button
            size="sm"
            variant="ghost"
            className="min-h-10 text-(length:--text-ui) text-muted-foreground sm:min-h-8"
            disabled={loading}
            onClick={() => void load({ before: page.messages[0].id })}
          >
            {t(older === "loading" && !cursor?.after ? "loading" : "earlier")}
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
      {online &&
        (tail === "error" || (older === "error" && !cursor?.after)) && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-center gap-2 text-(length:--text-ui)"
          >
            {t("readError")}
            <Button
              variant="outline"
              onClick={() => void load(tail === "error" ? undefined : cursor)}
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
        {/* Keep the scroll anchor, but retire old rows and exiting actions
            immediately when the same turn ID belongs to a new connection. */}
        <LastReply key={journalScope} value={lastReply}>
          <ol className="flex flex-col [&>[data-from=user]+[data-from=user]_[data-slot=message-bubble-content]]:rounded-se-md [&>[data-from=assistant]+[data-from=assistant]_[data-slot=message-bubble-content]]:rounded-ss-md">
            {rows.map(({ index, before }) => {
              const item = items[index];
              const entry = page?.messages[index];
              const prior = page?.messages[index - 1];
              const gap = entry && prior && prior.id + 1 < entry.id;
              const failed = older === "error" && cursor?.before === entry?.id;
              return (
                <li
                  key={item.id}
                  ref={window.measure}
                  data-virtual-row={index}
                  data-from={gap ? undefined : item.from}
                  data-live-reply={!entry || undefined}
                  aria-posinset={index + 1}
                  aria-setsize={items.length}
                  className={index === items.length - 1 ? undefined : "pb-4"}
                  style={{ marginTop: before }}
                >
                  {gap && (
                    <div
                      className="mb-4 text-center"
                      data-history-gap={entry.id}
                    >
                      {failed && (
                        <p role="alert" className="text-sm">
                          {t("readError")}
                        </p>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="min-h-10 text-(length:--text-ui) sm:min-h-8"
                        aria-disabled={loading}
                        aria-busy={
                          older === "loading" && cursor?.before === entry.id
                        }
                        onClick={(event) => {
                          if (loading) return;
                          const button = event.currentTarget;
                          void load(
                            { before: entry.id, after: prior.id },
                            () => {
                              if (button === document.activeElement)
                                viewport.current?.focus({
                                  preventScroll: true,
                                });
                            },
                          );
                        }}
                      >
                        {failed
                          ? t("retry")
                          : t("loadGap", { count: entry.id - prior.id - 1 })}
                      </Button>
                    </div>
                  )}
                  {entry?.origin ? (
                    <IncomingMessage
                      origin={entry.origin}
                      text={entry.text}
                      open={!!expanded?.has(item.id)}
                      onToggle={(trigger) => toggle(item.id, trigger)}
                    >
                      {entry.attachments?.length ? (
                        <HistoryFiles
                          chat={chat}
                          dispatch={dispatch}
                          entry={entry}
                        />
                      ) : null}
                      <AnnotatedText entry={entry} />
                    </IncomingMessage>
                  ) : (
                    <MessageRow
                      entry={entry}
                      chat={chat}
                      dispatch={dispatch}
                      animate={!!entry && entry.id > initialCount.current}
                    />
                  )}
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
    previous.deliveryScope === next.deliveryScope &&
    previous.currentTurnId === next.currentTurnId &&
    previous.busy === next.busy &&
    previous.chat.key === next.chat.key &&
    previous.chat.online === next.chat.online &&
    previous.chat.item.messageCount === next.chat.item.messageCount &&
    previous.chat.item.updatedAt === next.chat.item.updatedAt,
);
