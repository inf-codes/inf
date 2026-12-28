import { useTranslation } from "@inf.codes/i18n";
import { type Dispatch, isObject, type Json } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { ArrowUpRight, ChevronDown } from "@inf.codes/ui/components/icons";
import { useEffect, useState } from "react";
import { dateTime, invoke, plugin, type Run } from "./model";
import { Outcome } from "./outcome";
import type { Row } from "./sources";

type Step = { text: string; status: string };
function steps(value: Json, total: number): Step[] {
  if (!Array.isArray(value) || value.length !== total)
    throw Error("invalid run");
  return value.map((item) => {
    if (
      !isObject(item) ||
      typeof item.text !== "string" ||
      typeof item.status !== "string" ||
      !["completed", "failed", "cancelled", "running", "not_started"].includes(
        item.status,
      )
    )
      throw Error("invalid step");
    return { text: item.text, status: item.status };
  });
}

export function History({
  row,
  run,
  expanded,
  toggle,
  dispatch,
  open,
}: {
  row: Row;
  run: Run;
  expanded: boolean;
  toggle(): void;
  dispatch: Dispatch;
  open?: () => void;
}) {
  const { t, i18n } = useTranslation(plugin);
  const [items, setItems] = useState<Step[] | null>();
  const { stale, nodeId, task } = row;
  const { id, version } = task;
  const { id: runId, total } = run;
  useEffect(() => {
    if (!expanded || stale) return;
    let live = true;
    setItems(undefined);
    void invoke(dispatch, nodeId, "history", { id, runId })
      .then((data) => {
        if (live) setItems(steps(data, total));
      })
      .catch(() => {
        if (live) setItems(null);
      });
    return () => {
      live = false;
    };
  }, [dispatch, expanded, stale, nodeId, id, runId, total, version]);
  const reason =
    run.error &&
    t(`runError.${run.error}`, { defaultValue: t("runError.provider_failed") });
  const status = run.id === task.active?.id ? row.status : run.status;
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex flex-wrap items-center justify-between gap-x-1">
        <Button
          size="sm"
          variant="ghost"
          className="h-auto min-h-9 min-w-0 justify-start gap-1.5 px-0 py-2 text-start font-normal whitespace-normal pointer-coarse:min-h-11"
          aria-expanded={expanded}
          disabled={stale}
          onClick={toggle}
        >
          <ChevronDown
            aria-hidden="true"
            className={expanded ? "rotate-180" : ""}
          />
          <span className="text-xs tabular-nums">
            {dateTime(run.startedAt, run.timezone, i18n.language)} ·{" "}
            <Outcome status={status} />
            {run.total > 1 && status === "failed"
              ? t("failedAt", { number: run.step + 1, total: run.total })
              : t(`status.${status}`)}
          </span>
        </Button>
        {open && (
          <Button
            variant="link"
            size="sm"
            disabled={stale}
            className="px-0 text-xs pointer-coarse:min-h-11"
            onClick={open}
          >
            {t("openChat")} <ArrowUpRight aria-hidden="true" />
          </Button>
        )}
      </div>
      {reason && (!expanded || !items) && (
        <p className="ui-hint">
          {t("step", { number: run.step + 1 })} · {reason}
        </p>
      )}
      {expanded &&
        (!items ? (
          <p className="ui-hint">
            {t(
              items === null
                ? "error.unavailable"
                : stale
                  ? "outdated"
                  : "loading",
            )}
          </p>
        ) : (
          <ol className="grid min-w-0 gap-3 rounded-lg bg-muted/50 p-3">
            {items.map((item, index) => {
              const state = item.status === "running" ? status : item.status;
              return (
                <li className="grid gap-1" key={`${run.id}-${index}`}>
                  <strong className="text-xs font-medium">
                    <Outcome status={state} />
                    {t("step", { number: index + 1 })} · {t(`status.${state}`)}
                  </strong>
                  <span dir="auto" className="whitespace-pre-wrap">
                    {item.text}
                  </span>
                  {index === run.step && reason && (
                    <p className="ui-hint">{reason}</p>
                  )}
                </li>
              );
            })}
          </ol>
        ))}
    </div>
  );
}
