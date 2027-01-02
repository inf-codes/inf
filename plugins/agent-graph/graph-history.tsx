import { active, deliveryLabel } from "@inf.codes/plugin-inf-control/overview";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  MessageSquare,
} from "@inf.codes/ui/components/icons";
import { useI18n } from "@inf.codes/ui-runtime";
import { useLayoutEffect, useRef, useState } from "react";
import type { GraphProps, Part } from "./graph-diagram";

export function GraphHistory({
  part,
  chain,
  chats,
  openChat,
  close,
}: GraphProps & {
  part: Part;
  close: () => void;
}) {
  const { t: tr } = useI18n("ui");
  const worker = part.kind === "owner" ? null : part.worker;
  const chat = chats.get(worker ?? chain.owner);
  const parent = chats.get(chain.owner);
  const edge = chain.edges.find((row) => row.worker === worker);
  const [offset, page] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [offset]);
  if (!chat || !parent) return null;
  const messages = chain.messages.filter(
    (row) => !worker || row.from === worker || row.to === worker,
  );
  const end = messages.length - offset;
  const rows = messages.slice(Math.max(0, end - 12), end);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="flex max-h-[88dvh] flex-col gap-3 p-4 sm:max-w-xl sm:p-5">
        <DialogHeader className="shrink-0 gap-1 pe-6 [overflow-wrap:anywhere]">
          <DialogTitle className="max-h-[20dvh] overflow-y-auto text-base">
            {part.kind === "edge" && (
              <>
                <bdi>{parent.label}</bdi> {edge?.reply ? "⇄" : "→"}{" "}
              </>
            )}
            <bdi>{chat.label}</bdi>
          </DialogTitle>
          <DialogDescription>
            {part.kind === "edge"
              ? tr("Exchange")
              : part.kind === "owner"
                ? tr("Coordinator")
                : tr("Worker")}
            {edge && edge.tasks > 1 && ` · ${edge.tasks} tasks`}
            {chat.archived && " " + tr("· Archived")}
            {chain.closed && " " + tr("· Chain closed")}
          </DialogDescription>
        </DialogHeader>
        {messages.length > 12 && (
          <div className="flex shrink-0 flex-wrap gap-1">
            <Button
              className="min-h-10"
              variant="outline"
              size="sm"
              disabled={end <= 12}
              onClick={() => page(offset + 12)}
            >
              <ArrowLeft aria-hidden="true" />
              {tr("Older")}
            </Button>
            <Button
              className="min-h-10"
              variant="outline"
              size="sm"
              disabled={!offset}
              onClick={() => page(Math.max(0, offset - 12))}
            >
              {tr("Newer")}
              <ArrowRight aria-hidden="true" />
            </Button>
            {offset > 0 && (
              <Button
                className="min-h-10"
                variant="ghost"
                size="sm"
                onClick={() => page(0)}
              >
                {tr("Latest messages")}
              </Button>
            )}
          </div>
        )}
        <ol
          aria-label={tr("Task messages")}
          ref={list}
          className="min-h-0 divide-y overflow-y-auto overscroll-contain border-y [overflow-wrap:anywhere]"
        >
          {rows.map((row) => {
            const kind = row.assignment
              ? "Assignment"
              : row.from === chain.owner
                ? "Coordinator reply"
                : row.final
                  ? "Final report"
                  : "Reply";
            return (
              <li key={row.seq} className="grid gap-1.5 py-3 pe-1">
                <p className="font-medium">
                  <bdi>{chats.get(row.from)?.label ?? row.from}</bdi> →{" "}
                  <bdi>{chats.get(row.to)?.label ?? row.to}</bdi>
                </p>
                <p
                  className="select-text whitespace-pre-wrap leading-relaxed"
                  dir="auto"
                >
                  {row.text}
                </p>
                <p className="text-xs leading-5 text-muted-foreground">
                  {kind} ·{" "}
                  {deliveryLabel(
                    chain.closed && active(row.status) ? "stopped" : row.status,
                  )}
                  {" · "}
                  <span className="whitespace-nowrap" title={row.taskId}>
                    {tr("Task")} {row.taskId.slice(0, 8)}
                  </span>
                </p>
              </li>
            );
          })}
        </ol>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" className="min-h-10" onClick={close}>
            <ArrowLeft aria-hidden="true" />
            {tr("Back")}
          </Button>
          <Button
            variant="outline"
            className="min-h-10"
            title={chat.label}
            onClick={() => {
              close();
              openChat(chat.id);
            }}
          >
            <MessageSquare aria-hidden="true" />
            {part.kind === "edge" ? tr("Open worker chat") : tr("Open chat")}
            <ArrowUpRight aria-hidden="true" />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
