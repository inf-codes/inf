import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@inf.codes/ui/components/dialog";
import {
  ChevronRight,
  GitFork,
  ShieldCheck,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { type Chat, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useId, useRef, useState } from "react";
import { actions, type Delivery, graphChats, type Proposal } from "./model";
import { Notice, type Session, useOverview, useTarget } from "./session";

type ReviewProps = {
  draft: Proposal;
  session: Session;
};

// The composer only has room for a small prompt. Put the complete review
// in a scrollable dialog so paths and decisions are visible on phones.
export function ReviewPrompt({ draft, session }: ReviewProps) {
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button
            variant="outline"
            aria-label={`Review request for ${draft.title}`}
            className="h-auto min-h-11 w-full min-w-0 justify-start gap-2 rounded-xl px-3 py-2 text-start"
          />
        }
      >
        <ShieldCheck aria-hidden="true" />
        <span className="grid min-w-0 flex-1">
          <span className="truncate">
            {actions[draft.action] ?? draft.action}
          </span>
          <bdi className="truncate text-xs font-normal text-muted-foreground">
            {draft.title}
          </bdi>
        </span>
        Review <ChevronRight className="size-4" aria-hidden="true" />
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <Review draft={draft} session={session} modal />
        <Notice session={session} />
      </DialogContent>
    </Dialog>
  );
}

export function Review({
  draft,
  session,
  modal = false,
}: ReviewProps & { modal?: boolean }) {
  const { device, deviceId } = useTarget();
  const { state } = useCore();
  const source = state?.chats.find((chat) => chat.id === draft.chatId);
  const { expiresAt, proof } = draft;
  const Heading = modal ? DialogTitle : "h3";
  const Status = modal ? DialogDescription : "p";
  const [expired, expire] = useState(false);
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(
      () => expire(true),
      Math.max(0, expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const decide = (approve: boolean) => {
    if (!proof || (expiresAt && expiresAt <= Date.now())) return;
    void session.submit("decide", { id: draft.id, proof, approve });
  };
  return (
    <section
      className={
        modal
          ? "grid w-full min-w-0 gap-3 text-sm wrap-anywhere"
          : "grid w-full min-w-0 gap-2 rounded-xl border bg-background p-3 text-sm wrap-anywhere sm:gap-3 sm:p-4"
      }
    >
      <Heading className="flex items-center gap-2 pe-5 font-semibold">
        {draft.workspacePath ? (
          <GitFork className="size-4" aria-hidden="true" />
        ) : (
          <ShieldCheck className="size-4" aria-hidden="true" />
        )}
        {actions[draft.action] ?? draft.action}
      </Heading>
      <Status className="text-xs text-muted-foreground">
        Awaiting confirmation
      </Status>
      <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-xs leading-4 max-[380px]:grid-cols-1 sm:leading-5 [&>dt]:text-muted-foreground">
        <dt>Computer</dt>
        <dd>
          <bdi title={deviceId}>{device}</bdi>
        </dd>
        <dt>Requested from</dt>
        <dd>
          <bdi>{source?.title ?? draft.chatId}</bdi>
        </dd>
        <dt>Destination</dt>
        <dd>
          <bdi>{draft.title}</bdi>
        </dd>
        {draft.targetChatId && (
          <>
            <dt>Chat ID</dt>
            <dd>
              <code>{draft.targetChatId}</code>
            </dd>
          </>
        )}
        {draft.newTitle && (
          <>
            <dt>New name</dt>
            <dd>
              <bdi>{draft.newTitle}</bdi>
            </dd>
          </>
        )}
        {draft.provider && (
          <>
            <dt>Model</dt>
            <dd>
              {draft.provider} · {draft.model ?? "Default"}
            </dd>
          </>
        )}
        {draft.workspacePath && (
          <>
            <dt>Folder</dt>
            <dd>
              <code dir="ltr" className="select-text whitespace-pre-wrap">
                {draft.workspacePath}
              </code>
            </dd>
          </>
        )}
        {draft.branch && (
          <>
            <dt>Branch</dt>
            <dd>
              <code dir="ltr" className="select-text">
                {draft.branch}
              </code>
            </dd>
          </>
        )}
      </dl>
      {draft.message && (
        <>
          <p
            dir="auto"
            className="max-h-48 overflow-auto rounded-lg bg-muted px-3 py-2 whitespace-pre-wrap"
          >
            {draft.message}
          </p>
          <p className="ui-hint">Each message and reply may cost money.</p>
        </>
      )}
      {!proof || expired ? (
        <p role="status" className="ui-hint">
          This request is out of date. Ask the agent to review it again.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            className="min-h-10"
            disabled={session.busy}
            onClick={() => decide(true)}
          >
            Confirm
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-10"
            disabled={session.busy}
            onClick={() => decide(false)}
          >
            Decline
          </Button>
        </div>
      )}
    </section>
  );
}

export function Delegate({ chat }: { chat: Chat }) {
  const [open, setOpen] = useState(false);
  const { online, enabled } = useTarget();
  const session = useOverview(open);
  if (!enabled || chat.archived) return null;
  return (
    <>
      <Button
        size="icon-sm"
        className="max-md:size-10"
        variant="ghost"
        title="Delegate task"
        aria-label="Delegate task"
        disabled={!online}
        onClick={() => {
          session.dismiss();
          setOpen(true);
        }}
      >
        <GitFork aria-hidden="true" />
      </Button>
      {open && (
        <RequestForm
          source={chat}
          session={session}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function RequestForm({
  source,
  session,
  close,
  reply,
}: {
  source: Chat;
  session: Session;
  close(): void;
  reply?: Delivery;
}) {
  const { state } = useCore();
  const { busy, submit, data } = session;
  const { online } = useTarget();
  const id = useId();
  const [target, select] = useState("");
  const [message, setMessage] = useState("");
  const [title, setTitle] = useState("");
  const submitted = useRef<{ key: string; operationId: string } | null>(null);
  const chats = graphChats(state?.chats ?? []);
  const options = Array.from(chats.values()).filter(
    (item) => !item.archived && item.id !== source.id,
  );
  const valid =
    !!message.trim() &&
    (reply ||
      (target ? options.some((item) => item.id === target) : !!title.trim()));
  const to = reply && (reply.from === source.id ? reply.to : reply.from);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {reply ? "Reply to agent" : "Delegate task"}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            From <bdi>{source.title}</bdi>
            {to && (
              <>
                {" "}
                to <bdi>{chats.get(to)?.label ?? to}</bdi>
              </>
            )}
            . Each message and reply runs a model and may cost money.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || !data?.limit || !online) return;
            const fields = reply
              ? {
                  action: "reply",
                  task: reply.taskId,
                }
              : target
                ? { action: "send", chat: target }
                : { action: "start", title: title.trim() };
            const args = { ...fields, message };
            const key = JSON.stringify(args);
            if (submitted.current?.key !== key) {
              submitted.current = {
                key,
                operationId:
                  crypto.randomUUID?.() ??
                  crypto.getRandomValues(new Uint32Array(4)).join("-"),
              };
            }
            void submit(
              "request",
              {
                chatId: source.id,
                operationId: submitted.current.operationId,
                arguments: args,
              },
              close,
            );
          }}
        >
          {!reply && (
            <>
              <div className="grid gap-2">
                <Label htmlFor={id}>Destination chat</Label>
                <SelectField
                  id={id}
                  className="h-10 w-full"
                  value={target || "new"}
                  virtualized
                  items={[
                    { value: "new", label: "New chat" },
                    ...options.map((item) => ({
                      value: item.id,
                      label: item.label,
                    })),
                  ]}
                  disabled={busy}
                  onValueChange={(value) =>
                    select(value === "new" ? "" : value)
                  }
                />
              </div>
              {!target && (
                <Label className="flex-col items-stretch gap-2">
                  Title
                  <Input
                    className="h-10"
                    required
                    maxLength={240}
                    value={title}
                    disabled={busy}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                </Label>
              )}
            </>
          )}
          <Label className="flex-col items-stretch gap-2">
            Message
            <Textarea
              className="min-h-24 resize-y"
              required
              maxLength={4096}
              value={message}
              disabled={busy}
              onChange={(event) => setMessage(event.target.value)}
            />
          </Label>
          {data?.limit === 0 && (
            <p className="ui-hint">
              Messaging is off. Change the limit in Settings → Inf Control.
            </p>
          )}
          <Notice session={session} />
          <DialogFooter className="max-sm:[&>button]:min-h-10">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={close}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!online || busy || !valid || !data?.limit}
            >
              {reply ? "Send reply" : "Send task"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
