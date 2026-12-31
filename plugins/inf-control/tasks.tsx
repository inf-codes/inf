import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChevronRight,
  CircleStop,
  MessagesSquare,
} from "@inf.codes/ui/components/icons";
import { type Chat, useArea, useCore } from "@inf.codes/ui-runtime";
import { useLayoutEffect, useRef, useState } from "react";
import { GraphLink, type OpenChat, pages } from "./graph";
import { active, type Delivery, graphChats } from "./model";
import { RequestForm, ReviewPrompt } from "./request";
import { Notice, useOverview, useTarget } from "./session";

export function ChatTasks({
  chat,
  page,
  openChat,
}: {
  chat: Chat;
  page: string;
  openChat: OpenChat;
}) {
  const { state } = useCore();
  const { device, enabled, online } = useTarget();
  const visible = !useArea(pages).activeId;
  const session = useOverview(visible);
  const { busy, data, submit } = session;
  const [open, setOpen] = useState(false);
  const [stopping, stop] = useState<Delivery>();
  const [reply, respond] = useState<Delivery>();
  const [offset, setOffset] = useState(0);
  const [dismissed, dismiss] = useState<string>();
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (popup.current) popup.current.scrollTop = 0;
  }, [offset, open, stopping]);
  function close() {
    session.dismiss();
    setOpen(false);
    stop(undefined);
    respond(undefined);
    setOffset(0);
  }
  if (!enabled || !visible || !online) return null;
  if (!data) return session.loadError ? <Notice session={session} /> : null;
  const items = data.deliveries
    .filter((item) => item.from === chat.id || item.to === chat.id)
    .sort((a, b) => b.seq - a.seq);
  const proposals = data.proposals.filter((item) => item.chatId === chat.id);
  const link =
    data.open?.sourceChatId === chat.id && data.open.id !== dismissed
      ? data.open
      : undefined;
  if (!items.length && !proposals.length && !link && !open) return null;
  const chats = graphChats(state?.chats ?? []);
  const target = (row: Delivery) => (row.to === chat.id ? row.from : row.to);
  const activeRows = items.filter((row) => !row.stopped && active(row.status));
  const affected = new Set(
    data.deliveries
      .filter((row) => row.chainId === stopping?.chainId)
      .flatMap((row) => [row.from, row.to]),
  );
  return (
    <>
      {proposals.map((draft) => (
        <ReviewPrompt key={draft.id} draft={draft} session={session} />
      ))}
      {link && chats.has(link.chatId) && (
        <div className="flex min-w-0 items-center gap-2">
          <Button
            className="min-h-10 min-w-0"
            variant="outline"
            onClick={() => {
              dismiss(link.id);
              openChat(link.chatId);
            }}
          >
            <span className="truncate">
              Open {chats.get(link.chatId)?.label}
            </span>
            <ArrowUpRight />
          </Button>
          <Button variant="ghost" onClick={() => dismiss(link.id)}>
            Dismiss
          </Button>
        </div>
      )}
      {!open && <Notice session={session} />}
      {items.length > 0 && (
        <Button
          className="flex min-h-10 w-full min-w-0 justify-start gap-2 rounded-xl border border-border bg-background px-3 text-sm"
          variant="ghost"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <MessagesSquare aria-hidden="true" className="size-4 shrink-0" />
          <span className="shrink-0">Chat tasks</span>
          <bdi className="min-w-0 flex-1 truncate text-start text-xs font-normal text-muted-foreground">
            {activeRows[0] && chats.get(target(activeRows[0]))?.label}
          </bdi>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            {activeRows.length ? `${activeRows.length} active` : "History"}
          </span>
          <ChevronRight className="size-4" aria-hidden="true" />
        </Button>
      )}
      <Dialog
        open={open && !reply}
        onOpenChange={(next) => {
          if (!next && !busy) close();
        }}
      >
        <DialogContent ref={popup} className="sm:max-w-lg">
          {stopping ? (
            <>
              <DialogHeader>
                <DialogTitle>Stop chain</DialogTitle>
                <DialogDescription>
                  Only tasks and replies for this request on {device} will stop.
                  Their history will be kept.
                </DialogDescription>
              </DialogHeader>
              <ul className="grid gap-2 wrap-anywhere">
                {[...affected].map((id) => (
                  <li key={id}>
                    <bdi>{chats.get(id)?.label}</bdi> ·{" "}
                    <code className="text-xs text-muted-foreground">{id}</code>
                  </li>
                ))}
              </ul>
              <Notice session={session} />
              <DialogFooter className="max-sm:[&>button]:min-h-10">
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => stop(undefined)}
                >
                  Back
                </Button>
                <Button
                  variant="destructive"
                  disabled={busy}
                  onClick={() =>
                    submit("stop", { taskId: stopping.taskId }, close)
                  }
                >
                  Stop
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Chat tasks</DialogTitle>
                <DialogDescription className="pe-5 wrap-anywhere">
                  <bdi>{device}</bdi> ·{" "}
                  {data.limit === "unlimited"
                    ? "Unlimited messages per request for one hour."
                    : data.limit === 0
                      ? "Messaging off"
                      : `Up to ${data.limit} messages per request within one hour.`}{" "}
                  {data.limit !== 0 && "Each message and reply may cost money."}
                </DialogDescription>
              </DialogHeader>
              <ul className="min-w-0 divide-y">
                {items.slice(offset, offset + 12).map((row) => {
                  const other = chats.get(target(row));
                  const incoming = row.to === chat.id;
                  const Arrow = incoming ? ArrowDown : ArrowUp;
                  const closed =
                    row.stopped ||
                    row.status === "stopped" ||
                    (!!row.expiresAt && row.expiresAt <= Date.now());
                  return (
                    <li
                      key={row.seq}
                      className="grid min-w-0 gap-2 py-3 text-sm wrap-anywhere first:pt-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <Arrow
                          className="size-4 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <bdi className="min-w-0 flex-1 font-medium">
                          {incoming ? "From" : "To"}{" "}
                          {other?.label ?? target(row)}
                        </bdi>
                        <span className="text-xs text-muted-foreground capitalize">
                          {row.status}
                        </span>
                      </div>
                      <p
                        dir="auto"
                        className="max-h-44 overflow-y-auto whitespace-pre-wrap"
                      >
                        {row.text}
                      </p>
                      <details>
                        <summary className="cursor-pointer text-xs leading-5 text-muted-foreground">
                          Task {row.taskId.slice(0, 8)}
                          {row.final ? " · Final report" : ""}
                          {row.used !== undefined &&
                            (row.limit === "unlimited"
                              ? ` · ${row.used} messages`
                              : ` · ${row.used}/${row.limit} messages`)}
                          {row.provider && ` · ${row.provider}`}
                          {row.model && ` · ${row.model}`}
                        </summary>
                        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs [&>dt]:text-muted-foreground">
                          {row.expiresAt && (
                            <>
                              <dt>Deadline</dt>
                              <dd>
                                {new Date(row.expiresAt).toLocaleString()}
                              </dd>
                            </>
                          )}
                          <dt>Chat</dt>
                          <dd>
                            <code>{target(row)}</code>
                          </dd>
                          <dt>Task</dt>
                          <dd>
                            <code>{row.taskId}</code>
                          </dd>
                          <dt>Chain</dt>
                          <dd>
                            <code>{row.chainId}</code>
                          </dd>
                        </dl>
                      </details>
                      <div className="flex flex-wrap items-center gap-1">
                        {other && (
                          <Button
                            className="min-h-10 max-w-full"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              close();
                              openChat(other.id);
                            }}
                          >
                            <span className="truncate">Open {other.label}</span>
                            <ArrowUpRight />
                          </Button>
                        )}
                        <GraphLink
                          page={page}
                          taskId={row.taskId}
                          close={close}
                        />
                        {closed ? (
                          <span className="ui-hint">Chain closed</span>
                        ) : (
                          <>
                            <Button
                              className="min-h-10"
                              size="sm"
                              variant="ghost"
                              disabled={
                                busy ||
                                !other ||
                                other.archived ||
                                (typeof row.limit === "number" &&
                                  (row.used ?? 0) >= row.limit)
                              }
                              onClick={() => respond(row)}
                            >
                              Reply
                            </Button>
                            <Button
                              className="min-h-10"
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => stop(row)}
                            >
                              <CircleStop aria-hidden="true" />
                              Stop chain
                            </Button>
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {(offset > 0 || offset + 12 < items.length) && (
                <DialogFooter className="max-sm:[&>button]:min-h-10">
                  <Button
                    variant="outline"
                    disabled={!offset}
                    onClick={() => setOffset(offset - 12)}
                  >
                    Newer
                  </Button>
                  <Button
                    variant="outline"
                    disabled={offset + 12 >= items.length}
                    onClick={() => setOffset(offset + 12)}
                  >
                    Older
                  </Button>
                </DialogFooter>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
      {reply && (
        <RequestForm
          source={chat}
          reply={reply}
          session={session}
          close={() => respond(undefined)}
        />
      )}
    </>
  );
}
