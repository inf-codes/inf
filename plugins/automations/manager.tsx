import { useTranslation } from "@inf.codes/i18n";
import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { Input } from "@inf.codes/ui/components/input";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  CalendarClock,
  CalendarPlus,
  ListOrdered,
  Plus,
  Repeat2,
  Search,
  WifiOff,
} from "lucide-react";
import { memo, useState, useSyncExternalStore } from "react";
import type { ChatRow } from "../chats/model";
import type { Navigation } from "../workbench/context";
import { Detail, Status, When } from "./detail";
import { Editor } from "./editor";
import { plugin, type Task, type TaskContext } from "./model";
import { Outcome } from "./outcome";
import { type Row, useTasks } from "./sources";

const wide =
  typeof window !== "undefined"
    ? window.matchMedia("(min-width: 1024px)")
    : null;
function subscribe(notify: () => void) {
  wide?.addEventListener("change", notify);
  return () => wide?.removeEventListener("change", notify);
}
const initial = { query: "", node: "", status: "", type: "" };

const Summary = memo(function Summary({
  selected,
  choose,
  ...row
}: Row & {
  selected: boolean;
  choose(id: string): void;
}) {
  const { t } = useTranslation(plugin);
  const { task, nodeId, source, project } = row;
  const { plan, recent } = task;
  const last = recent[0];
  const recurring = plan.schedule.kind === "cron";
  const pipeline = plan.steps.length > 1;
  const Icon = pipeline ? ListOrdered : recurring ? Repeat2 : CalendarClock;
  return (
    <li className="min-w-0">
      <Button
        variant="ghost"
        aria-pressed={selected}
        onClick={() => choose(row.uid)}
        className="h-auto min-h-14 w-full items-start justify-start gap-3 rounded-xl px-3 py-3 text-start font-normal whitespace-normal aria-pressed:bg-muted"
      >
        <Icon
          aria-hidden="true"
          className="mt-0.5 size-4.5 shrink-0 text-muted-foreground"
        />
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <strong className="font-semibold" dir="auto">
              {plan.title}
            </strong>
            <Status row={row} />
          </span>
          <span className="text-xs leading-relaxed text-muted-foreground">
            {[
              nodeId,
              project,
              plan.target === "source" ? (source ?? t("missing")) : t("new"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <span className="text-xs leading-relaxed">
            {pipeline && `${t("pipeline", { count: plan.steps.length })} · `}
            {t(recurring ? "recurring" : "oneOff")}
            {(task.active ||
              (task.nextAt && !task.paused) ||
              task.notice === "skipped") && (
              <>
                {" · "}
                <When row={row} compact />
              </>
            )}
            {" · "}
            {plan.timezone}
          </span>
          {last && (
            <span className="text-xs leading-relaxed text-muted-foreground">
              <Outcome status={last.status} />
              {t("last", { status: t(`status.${last.status}`) })}
              {last.error &&
                " · " +
                  t("step", { number: last.step + 1 }) +
                  " · " +
                  t(`runError.${last.error}`, {
                    defaultValue: t("runError.provider_failed"),
                  })}
            </span>
          )}
          {row.stale && <span className="text-xs">{t("outdated")}</span>}
        </span>
      </Button>
    </li>
  );
});

type Props = TaskContext & { navigation: Navigation; visible: boolean };

// Activity suspends effects but React can still render hidden children.
// Subscribe to the live host and navigation contexts above this boundary.
export const Manager = memo(TaskPage, (_, next) => !next.visible);

function TaskPage(context: Props) {
  const { t } = useTranslation(plugin);
  const { selected, select } = context.navigation;
  const desktop = useSyncExternalStore(
    subscribe,
    () => wide?.matches ?? false,
    () => false,
  );
  const {
    nodes,
    ready,
    rows,
    sourceChats,
    loading,
    problems,
    subscriptions,
    refresh,
  } = useTasks(context);
  const [filters, setFilters] = useState(initial);
  const [selection, choose] = useState<string>();
  const [editing, setEditing] = useState<{
    nodeId: string;
    task?: Task;
    source?: string;
  }>();
  const { service } = context;
  const canUse = ({ nodeId, item }: ChatRow) =>
    !item.archived &&
    service?.turn(context.state, nodeId, item.id)?.status === "completed";
  const eligible = ready.filter((node) =>
    sourceChats.some((row) => row.nodeId === node && canUse(row)),
  );
  const computer = nodes.includes(filters.node) ? filters.node : "";
  const needle = filters.query.trim().toLowerCase();
  const filtered = rows.filter(({ nodeId, task, source, project, status }) => {
    if (computer && nodeId !== computer) return false;
    const { plan, agent, active, recent } = task;
    if (
      filters.status === "running"
        ? !active
        : filters.status === "failed"
          ? active || recent[0]?.status !== "failed"
          : filters.status && status !== filters.status
    )
      return false;
    if (filters.type === "pipeline" && plan.steps.length === 1) return false;
    if (filters.type === "single" && plan.steps.length !== 1) return false;
    if (filters.type === "cron" && plan.schedule.kind !== "cron") return false;
    if (filters.type === "once" && plan.schedule.kind === "cron") return false;
    return (
      !needle ||
      [
        nodeId,
        source,
        project,
        agent.provider,
        agent.model,
        plan.title,
        plan.timezone,
        ...plan.steps,
      ].some((value) => value?.toLowerCase().includes(needle))
    );
  });
  const active =
    filtered.find((row) => row.uid === selection) ??
    (desktop ? filtered[0] : undefined);
  const options = (values: string[]) =>
    values.map((value) => ({ value, label: t(`filters.${value}`) }));
  const selectClass = "h-10 min-w-0 w-full sm:h-9 pointer-coarse:min-h-11";
  const detail = active && (
    <Detail
      dispatch={context.dispatch}
      sourceChats={sourceChats}
      row={active}
      select={select}
      refresh={refresh}
      key={active.uid}
      edit={() => setEditing({ nodeId: active.nodeId, task: active.task })}
    />
  );
  const anyOnline = nodes.some((id) => context.state.nodes[id].online);
  const create = () => {
    const current = sourceChats.find(
      (row) =>
        row.nodeId === selected?.nodeId &&
        row.item.id === selected.id &&
        !selected.subagent &&
        eligible.includes(row.nodeId) &&
        canUse(row),
    );
    const nodeId = eligible.includes(computer)
      ? computer
      : (current?.nodeId ?? eligible[0]);
    if (nodeId)
      setEditing({
        nodeId,
        source: current?.nodeId === nodeId ? current.item.id : undefined,
      });
  };
  return (
    <main
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas text-sm [overflow-wrap:anywhere]"
      aria-label={t("title")}
    >
      {subscriptions}
      <div className="mx-auto flex min-h-0 w-full max-w-[86rem] flex-1 flex-col gap-3 p-3 sm:p-5 lg:gap-5 lg:p-6">
        <div className="grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)_auto]">
          <div className="relative min-w-0">
            <Search
              aria-hidden="true"
              className="absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              value={filters.query}
              aria-label={t("search")}
              placeholder={t("search")}
              className="h-10 ps-9 sm:h-9 pointer-coarse:min-h-11"
              onChange={(e) =>
                setFilters({ ...filters, query: e.target.value })
              }
            />
          </div>
          <Button
            className="h-10 gap-1.5 px-3 sm:h-9 lg:order-last pointer-coarse:min-h-11"
            aria-label={t("create")}
            onClick={create}
            disabled={!eligible.length}
          >
            <Plus aria-hidden="true" />{" "}
            <span className="max-sm:sr-only">{t("create")}</span>
          </Button>
          <div className="grid min-w-0 grid-cols-3 gap-1.5 max-lg:col-span-2 max-[380px]:grid-cols-[1.3fr_1fr_0.85fr]">
            <SelectField
              className={selectClass}
              value={computer}
              aria-label={t("computer")}
              items={[
                { value: "", label: t("allNodes") },
                ...nodes.map((id) => ({ value: id, label: id })),
              ]}
              onValueChange={(node) => setFilters({ ...filters, node })}
            />
            <SelectField
              className={selectClass}
              value={filters.status}
              aria-label={t("state")}
              items={[
                { value: "", label: t("state") },
                ...[
                  "scheduled",
                  "running",
                  "paused",
                  "completed",
                  "failed",
                  "cancelled",
                ].map((value) => ({ value, label: t(`status.${value}`) })),
              ]}
              onValueChange={(status) => setFilters({ ...filters, status })}
            />
            <SelectField
              className={selectClass}
              value={filters.type}
              aria-label={t("type")}
              items={[
                { value: "", label: t("type") },
                ...options(["single", "pipeline", "once", "cron"]),
              ]}
              onValueChange={(type) => setFilters({ ...filters, type })}
            />
          </div>
        </div>
        {!!problems.length && (
          <div
            role="status"
            className="flex max-h-24 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 overflow-y-auto text-xs text-muted-foreground"
          >
            {problems.map(({ nodeId, error }) => (
              <span
                className="inline-flex min-w-0 items-center gap-1.5"
                key={nodeId}
              >
                <WifiOff aria-hidden="true" className="size-4 shrink-0" />
                {t(error === "offline" ? "offline" : "unavailable", {
                  node: nodeId,
                })}
              </span>
            ))}
            {anyOnline && (
              <Button variant="link" size="sm" onClick={refresh}>
                {t("refresh")}
              </Button>
            )}
          </div>
        )}
        {filtered.length ? (
          <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="flex min-h-0 min-w-0 flex-col gap-2">
              <h2 className="px-3 text-xs font-medium text-muted-foreground">
                {t("count", { value: filtered.length })}
              </h2>
              <ul className="grid min-h-0 content-start gap-1 overflow-y-auto overscroll-contain pe-1">
                {filtered.map((row) => (
                  <Summary
                    key={row.uid}
                    {...row}
                    selected={active?.uid === row.uid}
                    choose={choose}
                  />
                ))}
              </ul>
            </div>
            {desktop ? (
              <section
                key={active?.uid}
                className="ui-card min-h-0 overflow-y-auto overscroll-contain p-5"
              >
                {detail}
              </section>
            ) : (
              <Dialog
                open={!!active}
                onOpenChange={(open) => {
                  if (!open) choose(undefined);
                }}
              >
                <DialogContent
                  className="max-h-[calc(100dvh-1.5rem)] max-w-[calc(100%-1rem)] gap-0 p-4 sm:max-w-lg"
                  closeLabel={t("close")}
                >
                  <DialogTitle className="sr-only">
                    {active?.task.plan.title}
                  </DialogTitle>
                  <DialogDescription className="sr-only">
                    {t("recent")}
                  </DialogDescription>
                  {detail}
                </DialogContent>
              </Dialog>
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-auto text-center">
            <CalendarPlus
              aria-hidden="true"
              className="mb-1 size-7 text-muted-foreground"
              strokeWidth={1.5}
            />
            <h2 className="ui-heading">
              {t(
                loading
                  ? "loading"
                  : rows.length
                    ? "noMatch"
                    : !anyOnline || problems.length === nodes.length
                      ? "noServer"
                      : "empty",
              )}
            </h2>
            {rows.length ? (
              <Button variant="link" onClick={() => setFilters(initial)}>
                {t("clear")}
              </Button>
            ) : (
              !loading && (
                <p className="ui-hint max-w-sm">
                  {t(
                    !anyOnline
                      ? "error.offline"
                      : eligible.length
                        ? "natural"
                        : "error.source",
                  )}
                </p>
              )
            )}
          </div>
        )}
        {!loading && problems.length < nodes.length && (
          <p className="ui-hint max-sm:text-xs">
            {t(
              !ready.length && rows.length
                ? "limit"
                : !eligible.length
                  ? "error.source"
                  : "server",
            )}
          </p>
        )}
        {editing && (
          <Editor
            {...context}
            {...editing}
            nodes={editing.task ? undefined : eligible}
            close={(saved) => {
              setEditing(undefined);
              if (saved && !editing.task) {
                setFilters(initial);
                choose(undefined);
              }
            }}
          />
        )}
      </div>
    </main>
  );
}
