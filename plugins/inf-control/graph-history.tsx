import { useTranslation } from "@inf.codes/i18n";
import { navigateTo } from "@inf.codes/plugin-sdk";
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
import { useLayoutEffect, useRef, useState } from "react";
import { useChatNavigation } from "../workbench/context";
import type { GraphProps, Part } from "./graph-diagram";
import { active, deliveryLabel, type Exchange, exchange } from "./graph-model";
import { useGraphRead } from "./graph-session";
import { plugin } from "./model";

type Cursor = { before: number } | { after: number } | null;

export function GraphHistory({
  part,
  diagram,
  chats,
  target,
  channel,
  close,
}: GraphProps & {
  part: Part;
  close: () => void;
}) {
  const { t } = useTranslation(plugin);
  const { select } = useChatNavigation();
  const { chain } = diagram;
  const worker = part.kind === "owner" ? null : part.worker;
  const chat = chats.get(worker ?? chain.owner);
  const parent = chats.get(chain.owner);
  const edge = diagram.edges.find((row) => row.worker === worker);
  const [cursor, page] = useState<Cursor>(null);
  const list = useRef<HTMLOListElement>(null);
  const {
    value: response,
    previous,
    failed,
    retry,
  } = useGraphRead<Exchange>(
    channel,
    target,
    [chain.taskId, worker, cursor],
    (lastPage) => {
      // Once the last page fills, anchor its first visible entry. Later
      // deliveries can be read with Next without moving the reader's place.
      const start = lastPage?.items[0]?.seq;
      const anchor =
        lastPage?.older && start && start > 1 ? { after: start - 1 } : null;
      return {
        kind: "messages",
        taskId: chain.taskId,
        worker,
        ...(cursor ?? anchor),
      };
    },
    (data) => exchange(data, chain, worker),
  );
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [cursor]);
  if (!chat || !parent) return null;
  const value = response ?? previous;
  const rows = value?.items ?? [];
  const first = rows.at(0);
  const last = rows.at(-1);
  const multiple =
    worker === null
      ? diagram.edges.length > 1 || diagram.edges[0].tasks > 1
      : (edge?.tasks ?? 0) > 1;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        closeLabel={t("close")}
        className="flex max-h-[88dvh] flex-col gap-3 p-4 sm:max-w-xl sm:p-5"
      >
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
            {t(
              part.kind === "edge"
                ? "graph.link"
                : part.kind === "owner"
                  ? "graph.owner"
                  : "graph.worker",
            )}
            {edge &&
              edge.tasks > 1 &&
              ` · ${t("graph.tasks", { count: edge.tasks })}`}
            {chat.archived && ` · ${t("graph.archived")}`}
            {chain.closed && ` · ${t("closed")}`}
          </DialogDescription>
        </DialogHeader>
        {failed ? (
          <div className="grid gap-3">
            <p role="alert">{t("graph.failed")}</p>
            <Button variant="outline" className="min-h-10" onClick={retry}>
              {t("graph.retry")}
            </Button>
          </div>
        ) : !value ? (
          <p role="status">{t("graph.loadingMessages")}</p>
        ) : !first || !last ? (
          <p role="status">{t("graph.noMessages")}</p>
        ) : (
          <>
            {(value.older || value.newer) && (
              <div className="flex shrink-0 flex-wrap gap-1">
                <Button
                  className="min-h-10"
                  variant="outline"
                  size="sm"
                  disabled={!value.older}
                  onClick={() => page({ before: first.seq })}
                >
                  <ArrowLeft aria-hidden="true" />
                  {t("older")}
                </Button>
                <Button
                  className="min-h-10"
                  variant="outline"
                  size="sm"
                  disabled={!value.newer}
                  onClick={() => page({ after: last.seq })}
                >
                  {t("newer")}
                  <ArrowRight aria-hidden="true" />
                </Button>
                {value.newer && (
                  <Button
                    className="min-h-10"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      if (cursor === null) retry();
                      else page(null);
                    }}
                  >
                    {t("graph.latest")}
                  </Button>
                )}
              </div>
            )}
            <ol
              aria-label={t("graph.messages")}
              aria-busy={!response}
              ref={list}
              className="min-h-0 divide-y overflow-y-auto overscroll-contain border-y [overflow-wrap:anywhere]"
            >
              {rows.map((row) => {
                const from = chats.get(row.from);
                const to = chats.get(row.to);
                if (!from || !to) return null;
                const kind = row.assignment
                  ? "graph.assignment"
                  : row.from === chain.owner
                    ? "graph.followUp"
                    : "graph.reply";
                const state =
                  chain.closed && active(row.status) ? "stopped" : row.status;
                return (
                  <li key={row.seq} className="grid gap-1.5 py-3 pe-1">
                    <p className="font-medium">
                      <bdi>{from.label}</bdi> → <bdi>{to.label}</bdi>
                    </p>
                    <p
                      className="whitespace-pre-wrap leading-relaxed"
                      dir="auto"
                    >
                      {row.text}
                    </p>
                    <p className="text-xs leading-5 text-muted-foreground">
                      {t(kind)} · {t(deliveryLabel(state))}
                      {multiple && (
                        <>
                          {" · "}
                          <span
                            className="whitespace-nowrap"
                            title={row.taskId}
                          >
                            {t("task", { id: row.taskId.slice(0, 8) })}
                          </span>
                        </>
                      )}
                    </p>
                  </li>
                );
              })}
            </ol>
          </>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" className="min-h-10" onClick={close}>
            <ArrowLeft aria-hidden="true" />
            {t("back")}
          </Button>
          <Button
            variant="outline"
            className="min-h-10"
            title={chat.label}
            onClick={() => {
              const current = channel.read(chat.id);
              if (!current || current.title !== chat.title) return;
              close();
              select({ nodeId: target.nodeId, id: chat.id });
              navigateTo("/");
            }}
          >
            <MessageSquare aria-hidden="true" />
            {t(part.kind === "edge" ? "graph.openWorker" : "graph.open")}
            <ArrowUpRight aria-hidden="true" />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
