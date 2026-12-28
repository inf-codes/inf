import { useTranslation } from "@inf.codes/i18n";
import type { PluginContext } from "@inf.codes/plugin-sdk";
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
  ChevronRight,
  CircleStop,
  MessagesSquare,
} from "@inf.codes/ui/components/icons";
import { useLayoutEffect, useRef, useState } from "react";
import type { GroupSession } from "../chats/model";
import { useComputers } from "../devices/display";
import { useChatVisible } from "../workbench/context";
import { GraphLink } from "./graph";
import {
  type Delivery,
  header,
  inbox,
  type Owner,
  plugin,
  stopPreview,
} from "./model";
import { OpenChat } from "./review";
import {
  type Channel,
  useChannel,
  useChatOwner,
  useMutation,
  useRequest,
} from "./session";

function Stop({
  channel,
  task,
  back,
  close,
}: {
  channel: Channel;
  task: string;
  back: () => void;
  close: () => void;
}) {
  const { t } = useTranslation(plugin);
  const computer = useComputers()(channel.address.nodeId);
  const { value, failed } = useRequest(
    channel,
    "inbox",
    task,
    stopPreview,
    null,
  );
  const { status, submit } = useMutation();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("stop")}</DialogTitle>
        <DialogDescription>
          {t("stopHint", { device: computer.fullName })}
        </DialogDescription>
      </DialogHeader>
      {value && (
        <ul className="grid gap-2 text-sm [overflow-wrap:anywhere]">
          {value.targets.map((row) => (
            <li key={row.id}>
              <bdi>{row.title}</bdi> ·{" "}
              <code className="text-xs text-muted-foreground">{row.id}</code>
            </li>
          ))}
        </ul>
      )}
      {failed || status === "failed" || status === "unknown" ? (
        <p role="alert" className="ui-hint">
          {t(status === "unknown" ? "unknown" : "failed")}
        </p>
      ) : null}
      <DialogFooter>
        <Button className="min-h-10" variant="outline" onClick={back}>
          {t("back")}
        </Button>
        <Button
          className="min-h-10"
          variant="destructive"
          disabled={!value || !!status}
          onClick={() =>
            void submit(
              async () =>
                !!value &&
                (await channel.invoke("stop", {
                  taskId: task,
                  proof: value.proof,
                })) === true,
              close,
            )
          }
        >
          {t("confirmStop")}
        </Button>
      </DialogFooter>
    </>
  );
}

function Row({
  row,
  channel,
  target,
  context,
  close,
  stop,
}: {
  row: Delivery;
  channel: Channel;
  target: Owner;
  context: PluginContext;
  close: () => void;
  stop: () => void;
}) {
  const { t, i18n } = useTranslation(plugin);
  const current = header(context.state, channel.address.nodeId, row.targetId);
  const Arrow = row.incoming ? ArrowDown : ArrowUp;
  const active = row.status === "pending" || row.status === "admitted";
  const status = row.stopped && active ? "stopped" : row.status;
  const deadline =
    row.expiresAt === undefined ? undefined : new Date(row.expiresAt);
  const stopButton = !row.stopped && (
    <Button size="sm" className="min-h-10" variant="ghost" onClick={stop}>
      <CircleStop aria-hidden="true" />
      {t("stop")}
    </Button>
  );
  return (
    <li className="grid min-w-0 gap-2 py-3 text-sm [overflow-wrap:anywhere] first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Arrow
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <bdi className="min-w-0 flex-1 font-medium">
          {t(row.incoming ? "from" : "to", { title: row.title })}
        </bdi>
        <span className="text-xs text-muted-foreground">
          {t(`status.${status}`)}
        </span>
      </div>
      <p dir="auto" className="max-h-44 overflow-y-auto whitespace-pre-wrap">
        {row.text}
      </p>
      <details>
        <summary className="cursor-pointer text-xs leading-5 text-muted-foreground">
          {t("task", { id: row.taskId.slice(0, 8) })} · {row.provider}
          {row.model ? ` · ${row.model}` : ""} ·{" "}
          {row.limit === "unlimited"
            ? t("countUnlimited", { used: row.used })
            : t("count", { used: row.used, limit: row.limit })}
        </summary>
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-xs [&>dt]:text-muted-foreground">
          {deadline && (
            <>
              <dt>{t("deadline")}</dt>
              <dd>
                <time dateTime={deadline.toISOString()}>
                  {deadline.toLocaleString(i18n.language, {
                    dateStyle: "short",
                    timeStyle: "short",
                  })}
                </time>
              </dd>
            </>
          )}
          <dt>{t("chat")}</dt>
          <dd>
            <code>{row.targetId}</code>
          </dd>
          <dt>{t("taskLabel")}</dt>
          <dd>
            <code>{row.taskId}</code>
          </dd>
          <dt>{t("message")}</dt>
          <dd>
            <code>{row.messageId}</code>
          </dd>
        </dl>
        {!active && stopButton}
      </details>
      <div className="flex flex-wrap items-center justify-between gap-1">
        {current && <OpenChat chat={current} channel={channel} close={close} />}
        <GraphLink target={target} taskId={row.taskId} close={close} />
        {row.stopped ? (
          <span className="ui-hint">{t("closed")}</span>
        ) : (
          active && stopButton
        )}
      </div>
    </li>
  );
}

function Messages({
  context,
  target,
  chatId,
  session,
}: {
  context: PluginContext;
  target: Owner;
  chatId: string;
  session?: GroupSession;
}) {
  const { t } = useTranslation(plugin);
  const channel = useChannel(context, target, chatId, session);
  const computer = useComputers()(target.nodeId);
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState(false);
  const [task, setTask] = useState<string>();
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (popup.current) popup.current.scrollTop = 0;
  }, [offset, task, open]);
  const { value, failed, refresh } = useRequest(
    channel,
    "inbox",
    offset,
    inbox,
    target.revision,
  );
  function close() {
    setTask(undefined);
    setOpen(false);
    setOffset(0);
  }
  const first = value?.items[0];
  if (!open && !first)
    return failed ? (
      <Button className="h-10" size="sm" variant="ghost" onClick={refresh}>
        {t("reload")}
      </Button>
    ) : null;
  const active = value?.active ?? 0;
  const working = value?.items.find(
    (row) =>
      !row.stopped && (row.status === "pending" || row.status === "admitted"),
  );
  return (
    <>
      <Button
        className="flex min-h-10 w-full min-w-0 justify-start gap-2 rounded-xl border bg-background px-3 text-sm"
        variant="ghost"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <MessagesSquare aria-hidden="true" className="size-4 shrink-0" />
        <span className="shrink-0">{t("tasks")}</span>
        <bdi className="min-w-0 flex-1 truncate text-start text-xs font-normal text-muted-foreground">
          {working?.title}
        </bdi>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          {active ? t("active", { count: active }) : t("history")}
        </span>
        <ChevronRight className="size-4" aria-hidden="true" />
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <DialogContent
          ref={popup}
          closeLabel={t("close")}
          className="sm:max-w-lg"
        >
          {task ? (
            <Stop
              key={task}
              channel={channel}
              task={task}
              close={close}
              back={() => setTask(undefined)}
            />
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{t("tasks")}</DialogTitle>
                <DialogDescription className="pe-5 [overflow-wrap:anywhere]">
                  <bdi>{computer.fullName}</bdi> ·{" "}
                  {target.limit === "unlimited"
                    ? t("budgetUnlimited")
                    : target.limit === 0
                      ? t("off")
                      : t("budget", { limit: target.limit })}
                  {target.limit !== 0 && ` ${t("cost")}`}
                </DialogDescription>
                {offset > 0 && active > 0 && (
                  <Button
                    className="min-h-10"
                    variant="outline"
                    onClick={() => setOffset(0)}
                  >
                    {t("showActive", { count: active })}
                  </Button>
                )}
              </DialogHeader>
              {failed && (
                <Button variant="outline" onClick={refresh}>
                  {t("reload")}
                </Button>
              )}
              {value && (
                <ul className="min-w-0 divide-y">
                  {value.items.map((row) => (
                    <Row
                      key={row.messageId}
                      row={row}
                      target={target}
                      context={context}
                      channel={channel}
                      close={close}
                      stop={() => setTask(row.taskId)}
                    />
                  ))}
                </ul>
              )}
              {(offset > 0 || value?.next) && (
                <DialogFooter>
                  <Button
                    variant="outline"
                    disabled={!offset}
                    onClick={() => setOffset(Math.max(0, offset - 12))}
                  >
                    {t("newer")}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!value?.next}
                    onClick={() => setOffset(value?.next ?? 0)}
                  >
                    {t("older")}
                  </Button>
                </DialogFooter>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

export function TaskPanel(context: PluginContext) {
  const current = useChatOwner(context);
  const visible = useChatVisible();
  if (!visible || !current?.target.revision) return null;
  return (
    <Messages
      key={current.key}
      context={context}
      target={current.target}
      chatId={current.chatId}
      session={current.session}
    />
  );
}
