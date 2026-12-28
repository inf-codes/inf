import { useTranslation } from "@inf.codes/i18n";
import { type Dispatch, navigateTo } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  Pause,
  Pencil,
  Play,
  Trash2,
} from "@inf.codes/ui/components/icons";
import { useState } from "react";
import type { ChatRow } from "../chats/model";
import type { Navigation } from "../workbench/context";
import { History } from "./history";
import { dateTime, endedOnce, failure, invoke, plugin, presets } from "./model";
import { Outcome } from "./outcome";
import type { Row } from "./sources";

export function Status({ row }: { row: Row }) {
  const { t } = useTranslation(plugin);
  const { active, plan, recent } = row.task;
  const error = !active && recent[0]?.status === "failed";
  const Icon = active
    ? Play
    : error
      ? CircleAlert
      : row.task.paused
        ? Pause
        : row.status === "scheduled"
          ? Clock
          : CircleCheck;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      <span>
        <Outcome status={row.status} />
        {t(`status.${row.status}`)}
      </span>
      {active &&
        plan.steps.length > 1 &&
        ` · ${active.step + 1}/${plan.steps.length}`}
    </span>
  );
}

export function When({ row, compact }: { row: Row; compact?: boolean }) {
  const { t, i18n } = useTranslation(plugin);
  const { active, nextAt, paused, plan, notice } = row.task;
  if (notice === "skipped" && !nextAt) return t("skipped");
  if (active)
    return t("progress", { number: active.step + 1, total: plan.steps.length });
  if (paused || !nextAt) return t("noNext");
  const label = t("next", {
    time: dateTime(nextAt, plan.timezone, i18n.language),
  });
  if (!compact) return label;
  return (
    <>
      <span className="sr-only">{label}</span>
      <time dateTime={new Date(nextAt).toISOString()} aria-hidden="true">
        {dateTime(nextAt, plan.timezone, i18n.language, true)}
      </time>
    </>
  );
}

function Controls({
  row,
  edit,
  refresh,
  dispatch,
}: Pick<Details, "row" | "edit" | "refresh" | "dispatch">) {
  const { t } = useTranslation(plugin);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const { task, nodeId, stale } = row;
  const { active, paused, nextAt, plan } = task;
  const locked = stale || pending || error === "unknown";
  const restart = endedOnce(task);
  const needsDate =
    paused &&
    plan.schedule.kind !== "cron" &&
    nextAt !== null &&
    nextAt <= Date.now();
  async function change(method: "pause" | "resume" | "delete") {
    if (locked) return;
    setPending(true);
    setError(undefined);
    try {
      await invoke(dispatch, nodeId, method, {
        id: task.id,
        version: task.version,
      });
    } catch (reason) {
      setError(failure(reason));
    } finally {
      setRemoving(false);
      setPending(false);
    }
  }
  return (
    <div className="grid gap-2">
      {needsDate && <p className="ui-hint">{t("needsDate")}</p>}
      <div className="flex flex-wrap gap-1.5 [&_button]:min-h-9 [&_button]:pointer-coarse:min-h-11">
        {!active && (
          <Button variant="outline" size="sm" onClick={edit} disabled={locked}>
            <Pencil aria-hidden="true" /> {t(restart ? "restart" : "edit")}
          </Button>
        )}
        {!restart &&
          (active ? !paused : (paused || nextAt !== null) && !needsDate) && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void change(paused ? "resume" : "pause")}
              disabled={locked}
            >
              {paused ? (
                <Play aria-hidden="true" />
              ) : (
                <Pause aria-hidden="true" />
              )}
              {t(active ? "stop" : paused ? "resume" : "pause")}
            </Button>
          )}
        {!active && !removing && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setRemoving(true)}
            disabled={locked}
            className="text-muted-foreground"
            aria-label={t("delete")}
          >
            <Trash2 aria-hidden="true" />{" "}
            <span className="max-sm:sr-only">{t("delete")}</span>
          </Button>
        )}
      </div>
      {removing && !active && (
        <div className="grid gap-2 rounded-lg bg-muted p-3">
          <p>{t("deleteHint", { title: plan.title })}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              className="pointer-coarse:min-h-11"
              variant="outline"
              disabled={pending}
              onClick={() => setRemoving(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              className="pointer-coarse:min-h-11"
              variant="destructive"
              disabled={locked}
              onClick={() => void change("delete")}
            >
              {t("deleteTask")}
            </Button>
          </div>
        </div>
      )}
      {error && (
        <div role="alert">
          {t(`error.${error}`)}
          <Button
            variant="link"
            onClick={() => {
              setError(undefined);
              refresh();
            }}
          >
            {t("refresh")}
          </Button>
        </div>
      )}
    </div>
  );
}

type Details = {
  dispatch: Dispatch;
  sourceChats: ChatRow[];
  row: Row;
  select: Navigation["select"];
  edit(): void;
  refresh(): void;
};
export function Detail({
  row,
  select,
  edit,
  refresh,
  dispatch,
  sourceChats,
}: Details) {
  const { t } = useTranslation(plugin);
  const { task, nodeId, source, project, stale } = row;
  const { active, recent, plan, agent } = task;
  const rule = plan.schedule;
  const preset =
    rule.kind === "cron" &&
    presets.find(([, value]) => value === rule.expression);
  const runs = [...(active ? [active] : []), ...recent];
  const [inspection, inspect] = useState<string>();
  const open = (id: string) => {
    select({ nodeId, id });
    navigateTo("/");
  };
  return (
    <div className="grid min-w-0 content-start gap-4 text-sm [overflow-wrap:anywhere]">
      <div className="grid min-w-0 gap-1.5">
        <Status row={row} />
        <h2 className="ui-heading" dir="auto">
          {plan.title}
        </h2>
        <p className="ui-hint">
          {[nodeId, project, agent.provider, agent.model]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p>
          {t(plan.target === "source" ? "inSource" : "inNew", {
            chat: source ?? t("missing"),
          })}
        </p>
      </div>
      <div className="grid gap-1.5">
        <strong className="font-medium tabular-nums">
          <When row={row} />
        </strong>
        <div className="ui-hint">
          {rule.kind === "cron"
            ? preset
              ? t(`presets.${preset[0]}`)
              : t("cronText", { expression: rule.expression })
            : rule.kind === "once"
              ? rule.at.replace("T", " ")
              : t("minutes", { value: rule.minutes })}
          {" · "}
          {plan.timezone}
        </div>
        {task.notice === "skipped" && !!task.nextAt && (
          <p className="ui-hint">{t("skipped")}</p>
        )}
        {stale && (
          <p role="status" className="ui-hint">
            {t("stale")}
          </p>
        )}
      </div>
      <Controls row={row} edit={edit} refresh={refresh} dispatch={dispatch} />
      <details
        className="group/steps border-t pt-4"
        open={!runs.some((run) => run.id === inspection)}
      >
        <summary className="flex cursor-pointer list-none items-center gap-1 font-medium [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden="true"
            className="size-3.5 shrink-0 group-open/steps:rotate-90 motion-safe:transition-transform"
          />
          {t(plan.steps.length > 1 ? "steps" : "instructions")}
        </summary>
        <ol
          className={
            plan.steps.length > 1
              ? "mt-2 grid list-decimal gap-2 ps-5 marker:text-muted-foreground"
              : "mt-2 grid"
          }
        >
          {plan.steps.map((text, index) => (
            <li
              key={`${index}-${text.slice(0, 20)}`}
              className="whitespace-pre-wrap"
              dir="auto"
            >
              {text}
            </li>
          ))}
        </ol>
      </details>
      <section className="grid min-w-0 gap-2 border-t pt-4">
        <h3 className="font-medium">{t("recent")}</h3>
        {!runs.length ? (
          <p className="ui-hint">{t("noRun")}</p>
        ) : (
          runs.map((run) => (
            <History
              key={run.id}
              row={row}
              run={run}
              expanded={inspection === run.id}
              toggle={() => inspect(inspection === run.id ? undefined : run.id)}
              dispatch={dispatch}
              open={
                sourceChats.some(
                  (c) => c.nodeId === nodeId && c.item.id === run.chatId,
                )
                  ? () => open(run.chatId)
                  : undefined
              }
            />
          ))
        )}
      </section>
    </div>
  );
}
