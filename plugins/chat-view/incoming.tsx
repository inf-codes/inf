import send from "@iconify-icons/ph/arrow-bend-up-right";
import linkIcon from "@iconify-icons/ph/arrow-up-right";
import chats from "@iconify-icons/ph/chats";
import info from "@iconify-icons/ph/info";
import { AgentIcon } from "@inf.codes/plugin-inf-control/agent-mention";
import { StreamingResponse } from "@inf.codes/ui/agents/streaming-response";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { ChevronRight, Laptop } from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import {
  errorMessage,
  Icon,
  type Message,
  type Selection,
  type Turn,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useId, useRef, useState } from "react";
import { Action, Copy } from "./actions";
import { useDisclosure } from "./disclosure";
import type { Delivery } from "./history";
import { Markdown } from "./markdown";
import { MentionText, useReport } from "./mentions";

type Origin = NonNullable<Turn["origin"]>;
type Props = { message: Message; openChat: Selection["openChat"] };

export function Forward({ message, openChat }: Props) {
  const { t: tr } = useI18n("ui");
  const [open, setOpen] = useState(false);
  const [selected, select] = useState("");
  const [receipt, setReceipt] = useState<Turn>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const operation = useRef<{ chatId: string; operationId: string }>(undefined);
  const { state, plugin } = useCore();
  const destinations = open
    ? (state?.chats.filter((c) => c.id !== message.chatId && !c.archived) ?? [])
    : [];
  const destination = destinations.find((c) => c.id === selected);

  function change(next: boolean) {
    if (pending.current) return;
    setOpen(next);
    if (!next) {
      setError("");
      if (receipt) {
        select("");
        setReceipt(undefined);
      }
    }
  }
  async function forward() {
    if (!destination || pending.current || receipt) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      if (operation.current?.chatId !== destination.id) {
        operation.current = {
          chatId: destination.id,
          operationId:
            crypto.randomUUID?.() ??
            crypto.getRandomValues(new Uint32Array(4)).join("-"),
        };
      }
      const delivered = await plugin<Turn>("inf.conversation", "forward", {
        ...operation.current,
        messageId: message.id,
      });
      setReceipt(delivered);
      operation.current = undefined;
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={change}>
      <Action
        label={tr("Forward message")}
        glyph={send}
        onClick={() => change(true)}
      />
      {open && (
        <DialogContent
          showCloseButton={false}
          className="grid-cols-[minmax(0,1fr)] gap-4"
        >
          <DialogTitle>{tr("Forward message")}</DialogTitle>
          {receipt ? (
            <>
              <p role="status" className="wrap-anywhere">
                {tr("Forwarded to")}{" "}
                <bdi>{destination?.title ?? tr("the selected chat")}</bdi>.
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="ghost" onClick={() => change(false)}>
                  {tr("Done")}
                </Button>
                {destination && (
                  <Button
                    onClick={() => {
                      change(false);
                      openChat(receipt.chatId);
                    }}
                  >
                    {tr("Open chat")}
                  </Button>
                )}
              </div>
            </>
          ) : (
            <>
              <p
                dir="auto"
                className="line-clamp-3 rounded-xl bg-subtle px-3 py-2 select-text whitespace-pre-wrap wrap-anywhere"
              >
                {message.text}
              </p>
              <Label className="min-w-0 flex-col items-stretch gap-2">
                {tr("Destination chat")}
                <NativeSelect
                  className="w-full min-w-0"
                  value={destination?.id ?? ""}
                  disabled={busy}
                  onChange={(event) => {
                    select(event.currentTarget.value);
                    setError("");
                  }}
                >
                  <NativeSelectOption disabled value="">
                    {tr("Select a chat")}
                  </NativeSelectOption>
                  {destinations.map((c) => {
                    const workspace = state?.workspaces.find(
                      (w) => w.id === c.workspaceId,
                    );
                    const project = state?.projects.find(
                      (p) => p.id === workspace?.projectId,
                    );
                    const label = [c.title, project?.name, c.id.slice(0, 8)]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <NativeSelectOption key={c.id} value={c.id}>
                        {label}
                      </NativeSelectOption>
                    );
                  })}
                </NativeSelect>
              </Label>
              <p className="text-[13px] text-dim">
                {tr(
                  "Saves the message text as a note. Attachments stay here. No agent will run.",
                )}
              </p>
              {error && (
                <p role="alert" className="wrap-anywhere text-danger">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => change(false)}
                >
                  {tr("Cancel")}
                </Button>
                <Button disabled={busy || !destination} onClick={forward}>
                  {busy ? tr("Forwarding…") : tr("Forward")}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}

function TaskId({ id, compact }: { id: string; compact?: boolean }) {
  const { t: tr } = useI18n("ui");
  const [feedback, setFeedback] = useState<"idCopied" | "copyIdFailed">();
  return (
    <Popover onOpenChange={() => setFeedback(undefined)}>
      <PopoverTrigger
        aria-label={compact ? tr("Show task ID") : undefined}
        title={compact ? tr("Show task ID") : undefined}
        className="inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:min-h-7"
      >
        {compact ? (
          <Icon glyph={info} size={16} />
        ) : (
          <>
            {tr("Task")}{" "}
            <code
              dir="ltr"
              className="underline decoration-dotted underline-offset-4"
            >
              {id.slice(0, 8)}
            </code>
            <span className="sr-only">{tr(", Show full task ID")}</span>
          </>
        )}
      </PopoverTrigger>
      <PopoverContent
        aria-label={tr("Task ID")}
        align="start"
        className="w-[min(17rem,var(--available-width))] p-3"
      >
        <PopoverTitle>{tr("Task ID")}</PopoverTitle>
        <PopoverDescription>
          <code
            dir="ltr"
            className="text-xs select-all [overflow-wrap:anywhere]"
          >
            {id}
          </code>
        </PopoverDescription>
        <Button
          type="button"
          variant="secondary"
          className="min-h-10 sm:min-h-8"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(id);
              setFeedback("idCopied");
            } catch {
              setFeedback("copyIdFailed");
            }
          }}
        >
          {tr("Copy task ID")}
        </Button>
        <span role="status" className="text-xs empty:sr-only">
          {feedback === "idCopied"
            ? tr("Copied")
            : feedback
              ? tr("Could not copy task ID")
              : null}
        </span>
      </PopoverContent>
    </Popover>
  );
}

export function ControlMessage({
  message,
  delivery,
  openChat,
}: Props & { delivery: Delivery }) {
  const { t: tr } = useI18n("ui");
  const { state } = useCore();
  const source = state?.chats.find((c) => c.id === delivery.chatId);
  const { task, link } = useReport(delivery.taskId);
  const { open, onOpenChange } = useDisclosure(
    { id: message.turnId, chatId: message.chatId },
    "report",
    [message.id],
  );
  const body = useId();
  if (task && delivery.label !== "Task from") {
    const handle = task.step.mention.slice(1);
    const computer = task.step.computer?.slice(1);
    const destination = computer ? link : source;
    return (
      <article
        data-slot="message"
        data-from="incoming"
        data-delivery=""
        data-agent-report=""
        className="min-w-0"
      >
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <button
            type="button"
            className="flex min-h-7 min-w-0 items-center gap-1.5 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-10"
            aria-controls={body}
            aria-expanded={open}
            onClick={() => onOpenChange(!open)}
          >
            <ChevronRight
              className={open ? "size-3.5 rotate-90" : "size-3.5"}
              aria-hidden
            />
            <AgentIcon providerId={task.step.providerId} />
            <bdi className="truncate font-medium text-secondary-foreground">
              {handle}
            </bdi>
            {computer && (
              <>
                <Laptop aria-hidden className="size-3.5" />
                <bdi className="truncate">{link?.name ?? computer}</bdi>
              </>
            )}
            <span className="shrink-0">{tr("Report")}</span>
          </button>
          {destination && (
            <button
              type="button"
              className="flex min-h-7 items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-10"
              title={destination.title}
              aria-label={tr("Open subchat · {title}", {
                title: destination.title,
              })}
              onClick={() => openChat(destination.id, link?.peer)}
            >
              <Icon glyph={linkIcon} size={13} />
            </button>
          )}
        </div>
        <div id={body} hidden={!open}>
          <p
            dir="auto"
            className="select-text whitespace-pre-wrap text-(length:--text-message) leading-relaxed [overflow-wrap:anywhere]"
          >
            <MentionText text={message.text} />
          </p>
          <div className="flex items-center">
            <Copy text={message.text} label={tr("Copy incoming message")} />
            <TaskId id={delivery.taskId} compact />
          </div>
        </div>
      </article>
    );
  }
  return (
    <article
      data-slot="message"
      data-from="incoming"
      data-delivery=""
      aria-label={tr(delivery.label)}
      className="min-w-0 [overflow-wrap:anywhere]"
    >
      <header className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {source ? (
          <button
            type="button"
            title={source.title}
            className="flex min-h-6 min-w-0 items-center gap-1.5 rounded-sm font-medium text-secondary-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-9"
            onClick={() => openChat(source.id)}
          >
            <Icon glyph={chats} size={14} />
            <bdi dir="auto" className="truncate">
              {source.title}
            </bdi>
            <Icon glyph={linkIcon} size={12} />
          </button>
        ) : (
          <span className="min-w-0 truncate">
            {delivery.title || tr("another chat")}
          </span>
        )}
        {delivery.label === "Task from" && (
          <span className="shrink-0">{tr("Task")}</span>
        )}
        <div className="chat-extra ms-auto flex shrink-0 items-center">
          <Copy text={message.text} label={tr("Copy incoming message")} />
          <TaskId id={delivery.taskId} compact />
        </div>
      </header>
      <p
        dir="auto"
        className="select-text whitespace-pre-wrap text-(length:--text-message) leading-relaxed"
      >
        <MentionText text={message.text} />
      </p>
    </article>
  );
}

export function Incoming({
  message,
  origin,
  canForward,
  openChat,
  openSource,
  anchorToggle,
}: Props & {
  origin: Origin;
  canForward: boolean;
  openSource: (origin: Origin) => void;
  anchorToggle: (target: HTMLButtonElement) => void;
}) {
  const { t: tr } = useI18n("ui");
  const { state } = useCore();
  const { open, onOpenChange } = useDisclosure(
    { id: message.turnId, chatId: message.chatId },
    "incoming",
    [message.id],
  );
  const body = useId();
  const source = state?.chats.find((c) => c.id === origin.chatId);
  return (
    <article
      data-slot="message"
      data-from="incoming"
      className="min-w-0 [overflow-wrap:anywhere]"
    >
      {/* Leave the first line above the jump button on narrow screens. */}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={body}
        onClick={(event) => {
          anchorToggle(event.currentTarget);
          onOpenChange(!open);
        }}
        className="group flex min-h-10 w-full scroll-my-1 items-center gap-2 rounded-md py-1 text-start text-(length:--text-ui) leading-5 text-muted-foreground select-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground/75 aria-expanded:scroll-mb-20 sm:min-h-8"
      >
        <svg
          aria-hidden="true"
          className="size-[18px] shrink-0"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M13 4H5a2 2 0 0 0-2 2v14l4-3h11a2 2 0 0 0 2-2v-5M21 3l-9 9m0-5v5h5" />
        </svg>
        <span className={open ? "min-w-0" : "truncate"}>
          {tr("From chat")}{" "}
          <bdi className="font-medium text-foreground">{origin.title}</bdi>
        </span>
        <ChevronRight className="size-3.5 shrink-0 group-aria-expanded:rotate-90 motion-safe:transition-transform" />
      </button>
      <div id={body} hidden={!open} className="ms-2 mt-2 border-s ps-4">
        {open && (
          <StreamingResponse
            status="complete"
            announce={false}
            labels={{ copy: "Copy message" }}
            copyText={message.text}
            trailingActions={
              <>
                <TaskId id={origin.taskId} />
                {source ? (
                  <Action
                    glyph={linkIcon}
                    label={tr("Open source chat")}
                    onClick={() => openSource(origin)}
                  />
                ) : (
                  <span className="text-xs text-dim">
                    {tr("Source unavailable")}
                  </span>
                )}
                {canForward && (
                  <Forward message={message} openChat={openChat} />
                )}
              </>
            }
          >
            {message.role === "assistant" ? (
              <Markdown text={message.text} disclosureId={message.id} />
            ) : (
              <p dir="auto" className="select-text whitespace-pre-wrap">
                {message.text}
              </p>
            )}
          </StreamingResponse>
        )}
      </div>
    </article>
  );
}
