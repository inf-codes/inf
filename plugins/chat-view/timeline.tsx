import downloadIcon from "@iconify-icons/ph/download-simple";
import { MessageGroup, MessageScroller } from "@inf.codes/ui/agents/message";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { Mascot } from "@inf.codes/ui/components/mascot";
import {
  type ReadingPosition,
  useVirtualRows,
} from "@inf.codes/ui/hooks/use-virtual-rows";
import {
  type Chat,
  errorMessage,
  Icon,
  type Selection,
  type Turn,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Action, Copy, download } from "./actions";
import { chatMemory, ReplyTurn, remember, revealAgent } from "./disclosure";
import {
  type History,
  pageSize as page,
  type Read,
  transcript,
  useHistory,
} from "./history";
import { MentionProvider } from "./mentions";
import { SelectionActions } from "./selection";
import { TurnRow } from "./turn";

function Export({
  chat,
  history,
  read,
}: {
  chat: Chat;
  history: History;
  read: Read;
}) {
  const { t: tr } = useI18n("ui");
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const request = useRef(0);
  useLayoutEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  async function prepare() {
    const id = ++request.current;
    const cancelled = () => id !== request.current;
    setProblem("");
    try {
      const value = await transcript(chat, history, read, cancelled);
      if (!cancelled()) setText(value);
    } catch (error) {
      if (!cancelled()) setProblem(errorMessage(error));
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(visible) => {
        setOpen(visible);
        if (!visible) {
          request.current++;
          setText("");
        }
      }}
    >
      <Action
        label={tr("Export chat")}
        glyph={downloadIcon}
        onClick={() => {
          setOpen(true);
          void prepare();
        }}
      />
      <DialogContent>
        <DialogTitle>{tr("Export chat")}</DialogTitle>
        <p className="text-dim">
          {tr(
            "Includes all messages in this chat and attachment names. File contents and activity logs are excluded.",
          )}
        </p>
        {problem ? (
          <>
            <p role="alert" className="wrap-anywhere text-danger">
              {problem}
            </p>
            <Button onClick={prepare}>{tr("Try again")}</Button>
          </>
        ) : !text ? (
          <p role="status">{tr("Loading chat history…")}</p>
        ) : (
          <div className="flex items-center justify-end gap-2">
            <Copy label={tr("Copy transcript")} text={text} />
            <Button
              onClick={() =>
                download(
                  new Blob([text], { type: "text/markdown;charset=utf-8" }),
                  chat.title + ".md",
                )
              }
            >
              <Icon glyph={downloadIcon} size={16} />
              {tr("Download Markdown")}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function EmptyChat({ archived }: { archived?: boolean }) {
  const { t: tr } = useI18n("ui");
  return (
    <div
      role="log"
      aria-label={tr("Messages")}
      className="empty-chat ui-reveal flex min-h-0 flex-1 select-none items-center justify-center text-foreground [container-type:size]"
    >
      <span
        aria-hidden="true"
        className="relative flex h-10 sm:h-12 [@container_(height<4rem)]:hidden"
      >
        <span className="chat-wordmark h-full [clip-path:inset(0_0_0_55%)]" />
        <Mascot face="idle" className="absolute top-0 left-0 h-full" />
      </span>
      <h1 className="sr-only">
        {archived ? tr("No messages") : tr("Start a conversation")}
      </h1>
    </div>
  );
}

type Surface = {
  chat: Chat;
  openChat: Selection["openChat"];
};
export function Timeline(props: Surface) {
  const reader = useHistory(props.chat);
  if (!reader.history.rows.length && !reader.history.hasMore)
    return <EmptyChat archived={props.chat.archived} />;
  return (
    <MentionProvider
      chatId={props.chat.id}
      active={reader.history.rows.some(
        (row) => row.delivery || row.messages.some((m) => m.text.includes("@")),
      )}
    >
      <Feed {...props} {...reader} />
    </MentionProvider>
  );
}

function Feed({
  chat,
  openChat,
  history,
  read,
  previous,
  busy,
  problem,
}: Surface & ReturnType<typeof useHistory>) {
  const { t: tr } = useI18n("ui");
  const core = useCore();
  const { bookmarks } = chatMemory(core.query);
  const { state } = core;
  const scope = (id: string) =>
    JSON.stringify([state?.identity.networkId, state?.identity.nodeId, id]);
  const key = scope(chat.id);
  const hasDestination =
    !chat.archived &&
    !!state?.chats.some((c) => c.id !== chat.id && !c.archived);
  function openSource(origin: NonNullable<Turn["origin"]>) {
    const message = state?.messages.find(
      (m) => m.id === origin.messageId && m.chatId === origin.chatId,
    );
    if (message && state) {
      const index = state.turns
        .filter((t) => t.chatId === origin.chatId)
        .findIndex((t) => t.id === message.turnId);
      if (index >= 0)
        remember(
          bookmarks,
          scope(origin.chatId),
          {
            first: Math.max(0, index - 1),
            position: {
              following: false,
              key:
                message.role === "assistant"
                  ? "reply-" + message.turnId
                  : "message-" + message.id,
              offset: -18,
            },
          },
          32,
        );
    }
    openChat(origin.chatId);
  }
  const [saved] = useState(() => bookmarks.get(key));
  const [position] = useState<ReadingPosition>(
    () => saved?.position ?? { following: true },
  );
  const [start, setFirst] = useState(() =>
    Math.min(saved?.first ?? Infinity, Math.max(0, history.rows.length - page)),
  );
  const first = Math.min(start, Math.max(0, history.rows.length - 1));
  const initial = useRef(history.rows.at(-1)?.turn.id);
  const viewport = useRef<HTMLElement>(null);
  const { items, keys, pin } = useMemo(() => {
    let animate = false;
    let pin: string | undefined;
    const items = history.rows.slice(first).flatMap((row) => {
      const { turn, messages } = row;
      const live =
        turn.status === "running" || turn.status === "waiting_for_input";
      const assistant = messages.findIndex((m) => m.role === "assistant");
      const extra =
        assistant < 0 &&
        !turn.origin &&
        (turn.status !== "completed" ||
          !!turn.activities?.length ||
          !!turn.images?.length ||
          !!turn.subagents?.length);
      const length = messages.length + Number(extra);
      const entries = Array.from({ length }, (_, i) => {
        const message = messages[i];
        const delivery = i === 0 && row.delivery;
        const from =
          turn.origin || delivery
            ? ("incoming" as const)
            : (message?.role ?? "assistant");
        const id = message ? "message-" + message.id : "turn-" + turn.id;
        const firstReply = i === assistant || !message;
        const effectiveId =
          firstReply && from === "assistant" ? "reply-" + turn.id : id;
        if (live && firstReply) pin = effectiveId;
        return {
          id: effectiveId,
          from,
          text: delivery
            ? delivery.label + " " + (delivery.title ?? "another chat")
            : turn.origin
              ? "From chat " + turn.origin.title
              : message?.text,
          row,
          message,
          i,
          firstReply,
          last: i === length - 1,
          animate: animate || (!message && live),
        };
      });
      if (initial.current === turn.id) animate = true;
      return entries;
    });
    return { items, keys: items.map((item) => item.id), pin };
  }, [history.rows, first]);
  const window = useVirtualRows({
    keys,
    viewport,
    estimate: 100,
    position,
    follow: true,
    pin,
  });
  const { rows, after } = window.slice();
  const [target, setTarget] = useState<{
    turnId: string;
    subagentId: string;
  }>();
  useLayoutEffect(() => {
    function navigate(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (detail?.chatId !== chat.id) return;
      const index = history.rows.findIndex(
        (row) => row.turn.id === detail.turnId,
      );
      const turn = history.rows[index]?.turn;
      if (!turn?.subagents?.some((agent) => agent.id === detail.subagentId))
        return;
      revealAgent(core, turn, detail.subagentId);
      if (index < first) setFirst(index);
      setTarget({ turnId: turn.id, subagentId: detail.subagentId });
    }
    globalThis.addEventListener("inf:subagent", navigate);
    return () => globalThis.removeEventListener("inf:subagent", navigate);
  }, [chat.id, history.rows, first, core]);
  useLayoutEffect(() => {
    if (!target) return;
    const index = keys.indexOf("reply-" + target.turnId);
    if (index >= 0) window.scrollTo(index);
    const frame = requestAnimationFrame(() => {
      const row = window.root.current?.querySelector(
        '[data-virtual-row="' + index + '"]',
      );
      const panel = Array.from(
        row?.querySelectorAll<HTMLElement>("[data-subagent]") ?? [],
      ).find((el) => el.dataset.subagent === target.subagentId);
      panel?.querySelector("button")?.focus({ preventScroll: true });
      panel?.scrollIntoView({ block: "center" });
      setTarget(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [keys, target, window.scrollTo, window.root]);
  useLayoutEffect(() => {
    return () => {
      bookmarks.delete(key);
      if (!position.following && position.key) {
        remember(bookmarks, key, { first, position: { ...position } }, 32);
      }
    };
  }, [bookmarks, key, first, position]);
  return (
    <>
      <MessageScroller
        viewportRef={viewport}
        label={tr("Messages")}
        busy={busy || !!pin}
        history={{ items, ...window }}
        viewportProps={{ tabIndex: 0 }}
        contentProps={{
          "aria-label": "Messages",
          "aria-live": window.following ? "polite" : "off",
        }}
        className="chat-history min-h-0 flex-1"
        viewportClassName="chat-viewport"
        railClassName="chat-rail"
        contentClassName="chat-content"
      >
        {(first > 0 || history.hasMore) && (
          <div className="relative text-center">
            {problem && (
              <p
                role="alert"
                title={problem}
                className="absolute inset-x-0 bottom-full truncate text-center text-xs text-danger"
              >
                {problem}
              </p>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="min-h-10 text-(length:--text-ui) text-muted-foreground sm:min-h-8"
              disabled={busy}
              onClick={() => {
                if (first > 0) setFirst(Math.max(0, first - page));
                else void previous();
              }}
            >
              {busy
                ? tr("Loading history…")
                : problem
                  ? tr("Retry loading history")
                  : tr("Show previous messages")}
            </Button>
          </div>
        )}
        <MessageGroup
          ref={window.root}
          className="gap-0"
          style={{ paddingBottom: after }}
        >
          <ol className="m-0 flex list-none flex-col p-0 [&>[data-from=user]+[data-from=user]_[data-slot=message-bubble-content]]:rounded-se-md [&>[data-from=assistant]+[data-from=assistant]_[data-slot=message-bubble-content]]:rounded-ss-md">
            {rows.map(({ index, before }) => {
              const item = items[index];
              const { turn } = item.row;
              return (
                <li
                  key={item.id}
                  ref={window.measure}
                  data-virtual-row={index}
                  data-turn={item.i === 0 ? turn.id : undefined}
                  data-message-id={item.message?.id}
                  data-message-turn={item.message?.turnId}
                  data-from={item.from}
                  data-live-reply={!item.message || undefined}
                  aria-posinset={index + 1}
                  aria-setsize={items.length}
                  className={index === items.length - 1 ? undefined : "pb-4"}
                  style={{ marginTop: before }}
                >
                  <ReplyTurn.Provider value={turn}>
                    <TurnRow
                      {...item.row}
                      chat={chat}
                      openChat={openChat}
                      openSource={openSource}
                      canForward={
                        hasDestination &&
                        turn.status !== "running" &&
                        turn.status !== "waiting_for_input"
                      }
                      index={item.i}
                      firstReply={item.firstReply}
                      last={item.last}
                      latest={item.row === history.rows.at(-1)}
                      animate={item.animate}
                      anchorToggle={window.anchorToggle}
                    />
                  </ReplyTurn.Provider>
                </li>
              );
            })}
          </ol>
        </MessageGroup>
      </MessageScroller>
      <SelectionActions
        viewport={viewport}
        chatId={chat.id}
        canCompose={
          !chat.archived &&
          !state?.turns.some(
            (turn) =>
              turn.chatId === chat.id && turn.status === "waiting_for_input",
          )
        }
      />
      {!!items.length && (
        <div className="chat-export">
          <Export chat={chat} read={read} history={history} />
        </div>
      )}
    </>
  );
}
