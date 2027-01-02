import chatsIcon from "@iconify-icons/ph/chats";
import { MessageJumpSlot } from "@inf.codes/ui/agents/message";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleStop,
  CircleX,
  Clock,
  MessageSquareText,
  MessagesSquare,
  Monitor,
  Undo,
  X,
} from "@inf.codes/ui/components/icons";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@inf.codes/ui/components/sheet";
import {
  type Chat,
  type ComposerActions,
  type Selection,
  Slot,
  useArea,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useLayoutEffect, useRef, useState } from "react";
import {
  active,
  backend,
  type Delivery,
  deliveryLabel,
  type NamedChat,
  namedChats,
} from "./model";
import { type ControlActions, Notice, useTarget } from "./overview";
import { useRelations } from "./relations";
import { ReplyForm, ReviewPrompt } from "./request";
import { useSession } from "./session";

// The overview is newest first. Page whole tasks so a reply and its assignment
// never land on different pages, then read each exchange in speaking order.
function groupTasks(deliveries: Delivery[], chatId: string) {
  const groups = new Map<string, Delivery[]>();
  for (const row of deliveries) {
    if (row.from !== chatId && row.to !== chatId) continue;
    const rows = groups.get(row.taskId);
    if (rows) rows.push(row);
    else groups.set(row.taskId, [row]);
  }
  return [...groups.values()].map((rows) => rows.reverse());
}

function TaskDetails({ rows, target }: { rows: Delivery[]; target: string }) {
  const { t: tr, locale } = useI18n("ui");
  const last = rows[rows.length - 1];
  const agents = new Set(
    rows
      .map(({ provider, model }) =>
        [provider, model].filter(Boolean).join(" · "),
      )
      .filter(Boolean),
  );
  return (
    <details className="group/details text-xs">
      <summary className="flex min-h-9 w-fit cursor-pointer list-none items-center gap-1 text-muted-foreground select-none hover:text-foreground pointer-coarse:min-h-11">
        <ChevronRight
          className="size-3.5 transition-transform group-open/details:rotate-90"
          aria-hidden="true"
        />
        {tr("Details")}
      </summary>
      <dl className="mb-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 wrap-anywhere select-text [&>dt]:text-muted-foreground">
        {last.used !== undefined && (
          <>
            <dt>{tr("Messages")}</dt>
            <dd>
              {typeof last.limit === "number"
                ? `${last.used} of ${last.limit}`
                : last.used}
            </dd>
          </>
        )}
        {last.expiresAt && (
          <>
            <dt>{tr("Deadline")}</dt>
            <dd>{new Date(last.expiresAt).toLocaleString(locale)}</dd>
          </>
        )}
        {agents.size > 0 && (
          <>
            <dt>{tr("Agents")}</dt>
            <dd>{[...agents].join(", ")}</dd>
          </>
        )}
        <dt>{tr("Chat")}</dt>
        <dd>
          <code>{target}</code>
        </dd>
        <dt>{tr("Task")}</dt>
        <dd>
          <code>{last.taskId}</code>
        </dd>
        <dt>{tr("Chain")}</dt>
        <dd>
          <code>{last.chainId}</code>
        </dd>
      </dl>
    </details>
  );
}

function TaskEntry({ row, incoming }: { row: Delivery; incoming: boolean }) {
  const { t: tr, locale } = useI18n("ui");
  const Arrow = incoming ? ArrowDown : ArrowUp;
  const kind = row.assignment ? "Task" : row.final ? "Final report" : "Reply";
  const date = row.createdAt ? new Date(row.createdAt) : undefined;
  return (
    <li className="relative grid min-w-0 grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2.5 pb-4 last:pb-0 not-last:before:absolute not-last:before:top-7 not-last:before:bottom-1 not-last:before:left-3 not-last:before:border-l">
      <span
        className={`grid size-6 place-items-center rounded-full ${incoming ? "bg-selected text-brand" : "bg-muted text-muted-foreground"}`}
      >
        <Arrow className="size-3.5" aria-hidden="true" />
      </span>
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 text-xs">
        <span
          className={
            incoming
              ? "font-medium text-brand"
              : "font-medium text-muted-foreground"
          }
        >
          {kind} {incoming ? tr("received") : tr("sent")}
        </span>
        {date && (
          <time
            className="text-muted-foreground tabular-nums"
            dateTime={date.toISOString()}
            title={date.toLocaleString(locale)}
          >
            <span className="sr-only">{date.toLocaleDateString(locale)} </span>
            {date.toLocaleTimeString(locale, {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
        )}
      </div>
      <p
        dir="auto"
        className="col-start-2 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap select-text"
      >
        {row.text}
      </p>
    </li>
  );
}

function TaskThread({
  rows,
  chatId,
  other,
  remote,
  initial,
  busy,
  onOpen,
  close,
  onReply,
  onStop,
}: {
  rows: Delivery[];
  chatId: string;
  other?: NamedChat;
  remote?: ReturnType<typeof useRelations>["children"][number];
  initial: boolean;
  busy: boolean;
  onOpen: Selection["openChat"];
  close: () => void;
  onReply: (row: Delivery) => void;
  onStop: (row: Delivery) => void;
}) {
  const { t: tr } = useI18n("ui");
  const [expanded, setExpanded] = useState(initial);
  const last = rows[rows.length - 1];
  const closed =
    last.stopped ||
    last.status === "stopped" ||
    (!!last.expiresAt && last.expiresAt <= Date.now());
  const status = rows.find((row) => active(row.status))?.status ?? last.status;
  const problem = status === "failed" || status === "interrupted";
  const stopped = closed || status === "cancelled";
  const Status = stopped
    ? CircleStop
    : problem
      ? CircleX
      : active(status)
        ? Clock
        : CircleCheck;
  const title = remote
    ? [remote.title, remote.name].join(" · ")
    : other?.label || last.workerTitle || tr("Unavailable chat");
  return (
    <li className="min-w-0">
      <div className="flex min-w-0 items-center gap-1 ps-3 pe-1.5 pt-1.5">
        {other || remote ? (
          <Button
            variant="link"
            aria-label={`Open ${title}`}
            title={title}
            className="h-9 min-w-0 shrink justify-start gap-1 px-0 font-medium text-foreground"
            onClick={() => {
              close();
              if (remote) onOpen(remote.id, remote.peer);
              else if (other) onOpen(other.id);
            }}
          >
            <bdi className="truncate">{title}</bdi>
            <ArrowUpRight
              aria-hidden="true"
              className="size-3.5 text-muted-foreground"
            />
          </Button>
        ) : (
          <span className="min-w-0 truncate text-sm font-semibold">
            {title}
          </span>
        )}
        <span
          className={`ms-auto flex shrink-0 items-center gap-1 text-xs ${stopped ? "text-muted-foreground" : problem ? "text-danger" : "text-brand"}`}
        >
          <Status aria-hidden="true" className="size-3.5" />
          {closed ? tr("Chain closed") : deliveryLabel(status)}
        </span>
        <Button
          size="icon"
          variant="ghost"
          className="size-9 text-muted-foreground pointer-coarse:size-10"
          aria-label={`${expanded ? "Collapse" : "Expand"} task with ${title}`}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown
            aria-hidden="true"
            className={`transition-transform ${expanded ? "rotate-180" : ""}`}
          />
        </Button>
      </div>
      {expanded ? (
        <>
          <ol
            className="min-w-0 px-3 pt-1 pb-1"
            aria-label={tr("Task messages")}
          >
            {rows.map((row) => (
              <TaskEntry key={row.seq} row={row} incoming={row.to === chatId} />
            ))}
          </ol>
          <div className="px-3">
            <TaskDetails
              rows={rows}
              target={last.to === chatId ? last.from : last.to}
            />
          </div>
          <div className="flex flex-wrap items-center gap-1 px-2 pb-2 text-muted-foreground empty:hidden">
            {!closed && !last.workerTitle && (
              <Button
                variant="secondary"
                size="sm"
                className="min-h-9 gap-1.5 rounded-lg pointer-coarse:min-h-11"
                disabled={
                  busy ||
                  !other ||
                  other.archived ||
                  (typeof last.limit === "number" &&
                    (last.used ?? 0) >= last.limit)
                }
                onClick={() => onReply(last)}
              >
                <Undo aria-hidden="true" />
                {tr("Reply")}
              </Button>
            )}
            <Slot<ControlActions>
              name="inf-control.actions/v1"
              context={{ taskId: last.taskId, close }}
            />
            {!closed && (
              <Button
                variant="ghost"
                size="icon"
                className="ms-auto size-10 hover:text-danger"
                aria-label={tr("Stop chain")}
                title={tr("Stop chain")}
                disabled={busy}
                onClick={() => onStop(last)}
              >
                <CircleStop aria-hidden="true" />
              </Button>
            )}
          </div>
        </>
      ) : (
        <button
          type="button"
          className="flex w-full min-w-0 items-center gap-2 px-3 pb-3 text-start text-sm text-muted-foreground"
          onClick={() => setExpanded(true)}
        >
          <span dir="auto" className="min-w-0 flex-1 truncate">
            {last.text}
          </span>
          <MessageSquareText className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="text-xs tabular-nums">{rows.length}</span>
        </button>
      )}
    </li>
  );
}

export function ChatTasks({
  chat,
  openChat,
  renderAction = (item) => item,
  rightPanel,
}: ComposerActions & {
  chat: Chat;
  openChat: Selection["openChat"];
}) {
  const { t: tr } = useI18n("ui");
  const { state } = useCore();
  const { device, enabled, online } = useTarget();
  const visible = !useArea("workbench.pages/v1").activeId;
  const session = useSession(visible);
  const { busy, data, submit } = session;
  const [legacyOpen, setOpen] = useState(false);
  const attach = rightPanel?.attach;
  const open = attach ? rightPanel?.active === backend : legacyOpen;
  const name = tr("Chat tasks");
  const closeLabel = tr("Close chat tasks");
  const tasks = groupTasks(data?.deliveries ?? [], chat.id);
  const links = useRelations(
    open && tasks.some((rows) => rows[0].workerPeer) ? chat.id : undefined,
  );
  const attached = enabled && visible && online && tasks.length > 0;
  useLayoutEffect(() => {
    if (attached && attach)
      return attach({ id: backend, name, closeLabel, icon: chatsIcon });
  }, [attach, attached, name, closeLabel]);
  const [stopping, stop] = useState<Delivery>();
  const [reply, respond] = useState<Delivery>();
  const [offset, setOffset] = useState(0);
  const [dismissed, dismiss] = useState<string>();
  const popup = useRef<HTMLDivElement>(null);
  const cancelStop = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!open) {
      stop(undefined);
      respond(undefined);
      setOffset(0);
      return;
    }
    if (popup.current) popup.current.scrollTop = 0;
    if (stopping) cancelStop.current?.focus({ preventScroll: true });
  }, [offset, open, stopping]);
  function close() {
    session.dismiss();
    if (attach) rightPanel?.show();
    else setOpen(false);
    stop(undefined);
    respond(undefined);
    setOffset(0);
  }
  if (!enabled || !visible || !online) return null;
  if (!data) return session.loadError ? <Notice session={session} /> : null;
  const proposals = data.proposals.filter((item) => item.chatId === chat.id);
  const link =
    data.open?.sourceChatId === chat.id && data.open.id !== dismissed
      ? data.open
      : undefined;
  if (!tasks.length && !proposals.length && !link && !open) return null;
  const chats = namedChats(state?.chats ?? []);
  const linkedChat = link && chats.get(link.chatId);
  const target = (row: Delivery) => (row.to === chat.id ? row.from : row.to);
  const activeTasks = tasks.filter((rows) =>
    rows.some((row) => !row.stopped && active(row.status)),
  );
  const affected = new Set(
    data.deliveries
      .filter((row) => row.chainId === stopping?.chainId)
      .flatMap((row) => [row.from, row.to]),
  );
  const body = open && (
    <div data-task-panel="" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {attach && (
        <div className="task-location flex min-w-0 items-center gap-2 border-b text-xs text-muted-foreground">
          {stopping ? (
            <strong>{tr("Stop chain")}</strong>
          ) : (
            <>
              <Monitor aria-hidden="true" className="size-3.5 shrink-0" />
              <bdi className="truncate">{device}</bdi>
              <span aria-hidden="true">/</span>
              <bdi className="min-w-0 truncate">{chat.title}</bdi>
            </>
          )}
        </div>
      )}
      <div
        className="task-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain"
        ref={popup}
      >
        <Notice session={session} />
        {stopping ? (
          <>
            <p className="mb-4 text-sm leading-relaxed wrap-anywhere">
              {tr("Only tasks and replies for this request on")}{" "}
              <bdi>{device}</bdi> {tr("will stop. Their history will be kept.")}
            </p>
            <ul
              aria-label={tr("Affected chats")}
              className="divide-y rounded-xl border border-input bg-background/60 px-3"
            >
              {[...affected].map((id) => (
                <li
                  key={id}
                  className="flex items-center gap-2 py-3 text-sm wrap-anywhere"
                >
                  <MessageSquareText
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                  <bdi>{chats.get(id)?.label || tr("Unavailable chat")}</bdi>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <ul
              className="task-threads grid min-w-0 grid-cols-1"
              aria-label={tr("Tasks")}
            >
              {tasks.slice(offset, offset + 12).map((rows, index) => (
                <TaskThread
                  key={rows[0].taskId}
                  rows={rows}
                  chatId={chat.id}
                  other={
                    rows[0].workerPeer ? undefined : chats.get(target(rows[0]))
                  }
                  remote={links.children.find(
                    (child) => child.id === rows[0].worker,
                  )}
                  initial={
                    index === 0 || rows.some((row) => active(row.status))
                  }
                  busy={busy}
                  onOpen={openChat}
                  close={close}
                  onReply={respond}
                  onStop={stop}
                />
              ))}
            </ul>
            {!tasks.length && (
              <p className="ui-hint text-center">
                {tr("No recent tasks in this chat.")}
              </p>
            )}
            {(offset > 0 || offset + 12 < tasks.length) && (
              <div className="mt-4 flex items-center justify-between gap-2">
                <Button
                  variant="outline"
                  className="min-h-10"
                  disabled={!offset}
                  onClick={() => setOffset(offset - 12)}
                >
                  {tr("Newer")}
                </Button>
                <Button
                  variant="outline"
                  className="min-h-10"
                  disabled={offset + 12 >= tasks.length}
                  onClick={() => setOffset(offset + 12)}
                >
                  {tr("Older")}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      {stopping && (
        <SheetFooter className="shrink-0 flex-row justify-end gap-2 border-t px-4 py-3">
          <Button
            ref={cancelStop}
            className="min-h-10"
            variant="outline"
            disabled={busy}
            onClick={() => stop(undefined)}
          >
            {tr("Back")}
          </Button>
          <Button
            className="min-h-10"
            variant="destructive"
            disabled={busy}
            onClick={() => submit("stop", { taskId: stopping.taskId }, close)}
          >
            {tr("Stop")}
          </Button>
        </SheetFooter>
      )}
    </div>
  );
  return (
    <>
      {proposals.map((draft) => (
        <ReviewPrompt key={draft.id} draft={draft} session={session} />
      ))}
      {link &&
        linkedChat &&
        renderAction(
          <div
            data-chat-link=""
            className="chat-task-strip flex min-w-0 items-center gap-1 rounded-xl border bg-card"
          >
            <Button
              type="button"
              variant="ghost"
              className="h-full min-w-0 flex-1 justify-start gap-2 rounded-[11px] border-0 px-3 text-xs hover:bg-muted/70"
              aria-label={tr("Open {name}", { name: linkedChat.label })}
              title={linkedChat.label}
              onClick={() => {
                dismiss(link.id);
                openChat(link.chatId);
              }}
            >
              <MessageSquareText
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <bdi dir="auto" className="flex-1 truncate text-start">
                {linkedChat.label}
              </bdi>
              <ArrowUpRight
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="me-1 shrink-0 text-muted-foreground"
              aria-label={tr("Dismiss")}
              title={tr("Dismiss")}
              onClick={() => dismiss(link.id)}
            >
              <X aria-hidden className="size-3.5" />
            </Button>
          </div>,
        )}
      {!open && <Notice session={session} />}
      {tasks.length > 0 &&
        renderAction(
          <div
            data-chat-tasks=""
            className="chat-task-strip flex w-full min-w-0 items-center rounded-xl border bg-card"
          >
            <Button
              className="h-full min-w-0 flex-1 justify-start gap-2 rounded-[11px] border-0 px-3 text-xs hover:bg-muted/70"
              variant="ghost"
              aria-haspopup={
                attach && !rightPanel?.compact ? undefined : "dialog"
              }
              aria-expanded={open}
              aria-label={[
                tr("Chat tasks"),
                activeTasks.length || tr("History"),
              ].join(" · ")}
              title={tr("Chat tasks")}
              onClick={() =>
                attach
                  ? rightPanel?.show(open ? undefined : backend)
                  : setOpen(true)
              }
            >
              <MessagesSquare aria-hidden="true" className="size-4 shrink-0" />
              <span className="chat-task-label shrink-0">
                {tr("Chat tasks")}
              </span>
              <bdi className="min-w-0 flex-1 truncate text-start text-xs font-normal text-muted-foreground">
                {activeTasks[0] && chats.get(target(activeTasks[0][0]))?.label}
              </bdi>
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                {activeTasks.length ? activeTasks.length : tr("History")}
              </span>
              <ChevronRight className="size-4" aria-hidden="true" />
            </Button>
            {MessageJumpSlot && <MessageJumpSlot />}
          </div>,
        )}
      {attach ? (
        rightPanel?.render?.(backend, body)
      ) : (
        <Sheet
          open={open && !reply}
          onOpenChange={(next) => {
            if (!next && !busy) close();
          }}
        >
          <SheetContent
            side="right"
            showCloseButton={false}
            className="isolate min-w-0 gap-0 border-border bg-popover data-[side=right]:w-full data-[side=right]:sm:max-w-[28rem]"
          >
            <SheetHeader className="shrink-0 flex-row items-start justify-between gap-2 border-b p-4 pe-3">
              <div className="grid min-w-0 gap-1">
                <SheetTitle className="text-lg font-semibold">
                  {stopping ? tr("Stop chain") : tr("Chat tasks")}
                </SheetTitle>
                <SheetDescription className="flex min-w-0 items-center gap-1.5 text-xs">
                  <Monitor aria-hidden="true" className="size-3.5 shrink-0" />
                  <bdi className="truncate">{device}</bdi>
                  <span aria-hidden="true">/</span>
                  <bdi className="min-w-0 truncate">{chat.title}</bdi>
                </SheetDescription>
              </div>
              <SheetClose
                aria-label={tr("Close chat tasks")}
                render={
                  <Button
                    disabled={busy}
                    variant="ghost"
                    size="icon"
                    className="size-10 text-muted-foreground"
                  />
                }
              >
                <X />
              </SheetClose>
            </SheetHeader>
            {body}
          </SheetContent>
        </Sheet>
      )}
      {reply && (
        <ReplyForm
          source={chat}
          reply={reply}
          session={session}
          close={() => respond(undefined)}
        />
      )}
    </>
  );
}
