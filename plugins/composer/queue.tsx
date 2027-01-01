import queue from "@iconify-icons/ph/queue";
import x from "@iconify-icons/ph/x";
import { Button } from "@inf.codes/ui/components/button";
import { errorMessage, Icon, useCore, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";
import { freehand } from "./models";

type Entry = {
  id: string;
  text: string;
  providerId?: string;
  paused?: boolean;
};
export function Queue({
  chatId,
  running,
  revision,
  paused,
  onPending,
}: {
  chatId: string;
  running: boolean;
  revision: number;
  paused: boolean;
  onPending(pending: boolean): void;
}) {
  const { t: tr } = useI18n("ui");
  const { query, plugin, error } = useCore();
  const [items, setItems] = useState<Entry[]>([]);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const pending = items.some((item) => !(item.paused ?? paused));
  useEffect(() => onPending(pending), [pending, onPending]);
  useEffect(() => {
    if (error || busy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const entries = await query<Entry[]>("plugin.call", {
          plugin: "inf.conversation",
          method: "queued",
          params: { chatId },
        });
        if (active) {
          // A resume request can itself be waiting for capacity. Show it
          // before the older messages that it will eventually unblock.
          setItems(
            entries.sort((a, b) => Number(!!a.paused) - Number(!!b.paused)),
          );
          if (running) timer = setTimeout(load, 2500);
        }
      } catch {
        // A node with an older conversation plugin can still send messages.
        if (active && running) timer = setTimeout(load, 5000);
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, chatId, error, busy, running, revision]);
  if (!items.length && !problem) return null;
  return (
    <fieldset
      aria-label={tr("Queued messages")}
      className="mb-1.5 max-h-[20dvh] min-w-0 overflow-y-auto rounded-xl border border-border bg-card px-3 py-1 text-[13px]"
    >
      {!running && !pending && items.length > 0 && (
        <p className="py-1 text-[12px] text-dim" role="status">
          {tr(
            "Queue paused. Send a new message to resume after it completes successfully.",
          )}
        </p>
      )}
      {items.map((item) => (
        <div key={item.id} className="flex items-center gap-2 text-dim">
          <Icon glyph={queue} size={15} />
          <span className="shrink-0 text-[12px]">
            {item.providerId === freehand
              ? `Freehand · ${tr("Full access")}`
              : tr("Queued")}
          </span>
          <span title={item.text} className="truncate text-text">
            {item.text}
          </span>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="ml-auto"
            aria-label={tr("Remove from queue")}
            disabled={!!busy || !!error}
            onClick={async () => {
              setProblem("");
              setBusy(item.id);
              try {
                await plugin("inf.conversation", "dequeue", {
                  chatId,
                  id: item.id,
                });
                setItems((list) =>
                  list.filter((entry) => entry.id !== item.id),
                );
              } catch (reason) {
                setProblem(errorMessage(reason));
              } finally {
                setBusy("");
              }
            }}
          >
            <Icon glyph={x} size={14} />
          </Button>
        </div>
      ))}
      {problem && (
        <p className="text-danger" role="alert">
          {problem}
        </p>
      )}
    </fieldset>
  );
}
