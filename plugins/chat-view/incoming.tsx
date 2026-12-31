import send from "@iconify-icons/ph/arrow-bend-up-right";
import incoming from "@iconify-icons/ph/arrow-down-left";
import link from "@iconify-icons/ph/arrow-up-right";
import caret from "@iconify-icons/ph/caret-right";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import {
  errorMessage,
  Icon,
  type Message,
  type Selection,
  type Turn,
  useCore,
} from "@inf.codes/ui-runtime";
import { useId, useRef, useState } from "react";
import { Action, Copy } from "./actions";
import { Markdown } from "./markdown";

type Origin = NonNullable<Turn["origin"]>;
type Props = { message: Message; openChat: Selection["openChat"] };

export function Forward({ message, openChat }: Props) {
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
        label="Forward message"
        glyph={send}
        onClick={() => change(true)}
      />
      {open && (
        <DialogContent
          showCloseButton={false}
          className="grid-cols-[minmax(0,1fr)] gap-4"
        >
          <DialogTitle>Forward message</DialogTitle>
          {receipt ? (
            <>
              <p role="status" className="wrap-anywhere">
                Forwarded to{" "}
                <bdi>{destination?.title ?? "the selected chat"}</bdi>.
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="ghost" onClick={() => change(false)}>
                  Done
                </Button>
                {destination && (
                  <Button
                    onClick={() => {
                      change(false);
                      openChat(receipt.chatId);
                    }}
                  >
                    Open chat
                  </Button>
                )}
              </div>
            </>
          ) : (
            <>
              <p
                dir="auto"
                className="line-clamp-3 rounded-xl bg-subtle px-3 py-2 whitespace-pre-wrap wrap-anywhere"
              >
                {message.text}
              </p>
              <Label className="min-w-0 flex-col items-stretch gap-2">
                Destination chat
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
                    Select a chat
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
                Saves the message text as a note. Attachments stay here. No
                agent will run.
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
                  Cancel
                </Button>
                <Button disabled={busy || !destination} onClick={forward}>
                  {busy ? "Forwarding…" : "Forward"}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}

function TaskId({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        variant="ghost"
        size="sm"
        className="gap-1 px-1.5 text-[12px] text-dim"
        aria-label="Show full task ID"
        onClick={() => setOpen(true)}
      >
        Task
        <code
          className="underline decoration-dotted underline-offset-4"
          dir="ltr"
        >
          {id.slice(0, 8)}
        </code>
      </Button>
      <DialogContent className="grid-cols-[minmax(0,1fr)] gap-3">
        <DialogTitle>Task ID</DialogTitle>
        <div className="flex items-center gap-2">
          <code
            className="min-w-0 flex-1 text-[13px] wrap-anywhere select-all"
            dir="ltr"
          >
            {id}
          </code>
          <Copy label="Copy task ID" text={id} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function Incoming({
  message,
  origin,
  canForward,
  openChat,
  openSource,
  open,
  toggle,
}: Props & {
  origin: Origin;
  canForward: boolean;
  openSource: (origin: Origin) => void;
  open: boolean;
  toggle: (target: HTMLButtonElement) => void;
}) {
  const { state } = useCore();
  const body = useId();
  const source = state?.chats.find((c) => c.id === origin.chatId);
  return (
    <article data-from="incoming" className="min-w-0 wrap-anywhere">
      <Button
        type="button"
        variant="ghost"
        aria-expanded={open}
        aria-controls={body}
        className="-ml-1.5 flex h-auto min-h-8 max-w-full justify-start gap-1.5 px-1.5 py-1 text-left text-[14px] leading-5 font-normal whitespace-normal text-dim max-[721px]:min-h-10"
        onClick={(event) => toggle(event.currentTarget)}
      >
        <Icon glyph={incoming} size={16} />
        <span className={open ? "min-w-0" : "truncate"}>
          From chat <bdi className="font-medium text-text">{origin.title}</bdi>
        </span>
        <span className={open ? "flex rotate-90" : "flex"}>
          <Icon glyph={caret} size={14} />
        </span>
      </Button>
      <div
        id={body}
        hidden={!open}
        className="mt-1 ml-1.5 min-w-0 border-l border-border pl-3"
      >
        {open && (
          <>
            {message.role === "assistant" ? (
              <Markdown text={message.text} />
            ) : (
              <p dir="auto" className="whitespace-pre-wrap">
                {message.text}
              </p>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-1">
              <Copy text={message.text} />
              <TaskId id={origin.taskId} />
              {source ? (
                <Action
                  glyph={link}
                  label="Open source chat"
                  onClick={() => openSource(origin)}
                />
              ) : (
                <span className="text-xs text-dim">Source unavailable</span>
              )}
              {canForward && <Forward message={message} openChat={openChat} />}
            </div>
          </>
        )}
      </div>
    </article>
  );
}
