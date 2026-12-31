import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import {
  Archive,
  ArrowUpRight,
  CalendarClock,
  CalendarPlus,
  ChevronRight,
  Clock,
  History,
  ListOrdered,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  X,
} from "@inf.codes/ui/components/icons";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import { errorMessage, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";
import { Filters, ProjectMenu, Tabs } from "./board";
import { Editor } from "./editor";
import { dateTime, endedOnce, type Run, type Task } from "./model";
import {
  asRow,
  type Source,
  SourceContext,
  transport,
  useOwner,
  useSources,
} from "./sources";

const backend = "inf.automation";
const status = (t: Task) =>
  t.active
    ? "Running"
    : t.paused
      ? "Paused"
      : endedOnce(t)
        ? "Finished"
        : "Scheduled";
const frequency = (t: Task) =>
  t.plan.schedule.kind === "cron" ? "Recurring" : "One-off";
function when(task: Task) {
  const schedule = task.plan.schedule;
  if (task.active)
    return `Step ${task.active.step + 1} of ${task.active.total}`;
  if (task.paused || !task.nextAt)
    return schedule.kind === "cron"
      ? schedule.expression
      : schedule.kind === "delay"
        ? `After ${schedule.minutes} min`
        : schedule.at.replace("T", " ");
  return dateTime(task.nextAt, task.plan.timezone, navigator.language, true);
}
function Status({ task }: { task: Task }) {
  return (
    <Badge
      variant="secondary"
      className={
        task.paused ? "text-muted-foreground" : task.active ? "text-brand" : ""
      }
    >
      {status(task)}
    </Badge>
  );
}
function HistorySteps({ taskId, run }: { taskId: string; run: Run }) {
  const { query } = useOwner();
  const [open, expand] = useState(false);
  const [items, set] = useState<{ status: string; text: string }[]>();
  const [error, fail] = useState("");
  useEffect(() => {
    if (!open) return;
    let live = true;
    fail("");
    void query<{ status: string; text: string }[]>("plugin.call", {
      plugin: backend,
      method: "history",
      params: { id: taskId, runId: run.id },
    }).then(
      (value) => {
        if (live) set(value);
      },
      (e) => {
        if (live) fail(errorMessage(e));
      },
    );
    return () => {
      live = false;
    };
  }, [open, taskId, run.id, run.step, run.status, query]);
  return (
    <div>
      <Button
        size="sm"
        className="h-auto p-0 text-muted-foreground"
        variant="link"
        aria-expanded={open}
        onClick={() => expand(!open)}
      >
        {open ? "Hide steps" : "Show steps"}
      </Button>
      {open &&
        (error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : items ? (
          <ol className="my-2 space-y-2 border-l border-line pl-3">
            {items.map((item, i) => (
              <li className="grid gap-1" key={`${i}-${item.text.slice(0, 20)}`}>
                <strong className="text-xs font-medium text-muted-foreground">
                  Step {i + 1} · {item.status}
                </strong>
                <span className="whitespace-pre-wrap">{item.text}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p>Loading steps…</p>
        ))}
    </div>
  );
}

function Detail({
  task,
  close,
  edit,
  run,
  busy,
  openChat,
}: {
  task: Task;
  close: () => void;
  edit: () => void;
  run: (action: string, extra?: object) => void;
  busy: boolean;
  openChat: (id: string) => void;
}) {
  const { state } = useOwner();
  const [confirm, ask] = useState(false);
  const { plan, agent, recent, active } = task;
  const history: Run[] = active
    ? [active, ...recent.filter((item) => item.id !== active.id)]
    : recent;
  const source = state?.chats.find((c) => c.id === task.source);
  return (
    <article
      aria-label="Task details"
      className="min-w-0 space-y-5 p-3 wrap-anywhere sm:p-5"
    >
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Status task={task} />
          <span className="text-xs text-muted-foreground">
            {frequency(task)} · {plan.timezone}
          </span>
          <Button
            size="icon-sm"
            variant="ghost"
            className="ml-auto"
            aria-label="Close task details"
            onClick={close}
          >
            <X />
          </Button>
        </div>
        <h2 className="text-lg font-semibold">{plan.title}</h2>
        <p className="flex items-center gap-2 text-sm">
          <Clock className="size-4" />
          {!task.paused && !active && task.nextAt ? "Next run · " : null}
          {when(task)}
          {plan.schedule.kind === "cron" &&
            task.nextAt &&
            !task.paused &&
            !active && (
              <code className="text-xs text-muted-foreground">
                {plan.schedule.expression}
              </code>
            )}
        </p>
        <p className="text-xs text-muted-foreground">
          {[
            agent.provider,
            agent.model,
            plan.target === "new" ? "New chat per run" : "Same chat",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <Button
          variant="link"
          size="sm"
          className="h-auto max-w-full p-0"
          disabled={!source}
          onClick={() => openChat(task.source)}
        >
          <span className="truncate">
            {source?.title ?? "Chat unavailable"}
          </span>
          <ArrowUpRight />
        </Button>
        {task.notice && (
          <p role="status" className="text-xs text-muted-foreground">
            {task.notice}
          </p>
        )}
      </header>
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          disabled={busy || !!active}
          onClick={() => run("runNow")}
        >
          <Play />
          Run now
        </Button>
        {!endedOnce(task) && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              run("setPaused", { paused: !!active || !task.paused })
            }
          >
            {active || !task.paused ? (
              <>
                <Pause />
                {active ? "Stop and pause" : "Pause"}
              </>
            ) : (
              <>
                <Play />
                Resume
              </>
            )}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !!active}
          onClick={edit}
        >
          <Pencil />
          {endedOnce(task) ? "Restart" : "Edit"}
        </Button>
        {confirm ? (
          <>
            <Button
              size="sm"
              variant="destructive"
              disabled={busy || !!active}
              onClick={() => run("archive")}
            >
              Confirm archive
            </Button>
            <Button size="sm" variant="ghost" onClick={() => ask(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || !!active}
            onClick={() => ask(true)}
          >
            <Archive />
            Archive
          </Button>
        )}
      </div>
      <section className="space-y-3 border-t border-line pt-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <ListOrdered className="size-4" />
          Instructions
        </h3>
        <ol className="space-y-2">
          {plan.steps.map((step, i) => (
            <li className="flex gap-2" key={`${task.version}-${i}`}>
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs text-muted-foreground">
                {i + 1}
              </span>
              <span className="whitespace-pre-wrap">{step}</span>
            </li>
          ))}
        </ol>
      </section>
      <section className="space-y-3 border-t border-line pt-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <History className="size-4" />
          Run history
        </h3>
        {!history.length && (
          <p className="text-sm text-muted-foreground">No runs yet</p>
        )}
        {history.map((item) => (
          <div key={item.id} className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-xs text-muted-foreground">
                {dateTime(item.startedAt, item.timezone, navigator.language)}
              </span>
              <span className="text-xs capitalize" data-status={item.status}>
                {item.status} · {Math.min(item.step + 1, item.total)}/
                {item.total}
              </span>
            </div>
            {item.error && <p className="text-xs text-danger">{item.error}</p>}
            <HistorySteps taskId={task.id} run={item} />
            {item.chatId && (
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0"
                onClick={() => openChat(item.chatId)}
              >
                Open chat <ArrowUpRight />
              </Button>
            )}
          </div>
        ))}
      </section>
    </article>
  );
}

export function Manager({
  source,
  openChat,
  create,
}: {
  source?: string;
  openChat: (id: string, peer: string | null) => void;
  create: boolean;
}) {
  const {
    state,
    query,
    plugin,
    selected,
    local,
    error: connectionError,
  } = useCore();
  const { others, commit, refresh: refreshOthers } = useSources();
  const [device, selectDevice] = useState("");
  const here: Source | undefined = state
    ? {
        peer: selected,
        name:
          selected ??
          (others.length ? state.identity.deviceId : "This computer"),
        state,
      }
    : undefined;
  const [data, set] = useState<Task[]>();
  const [filter, search] = useState("");
  const [kind, chooseKind] = useState("");
  const [phase, choosePhase] = useState("");
  const [projectKey, chooseProject] = useState<string>();
  const [selection, choose] = useState<string | null>();
  const [editor, edit] = useState<
    { owner: Source; task?: Task; projectId?: string } | undefined
  >(create && here ? { owner: here } : undefined);
  const [busy, working] = useState(false);
  const writing = useRef(false);
  const [error, fail] = useState("");
  const [refresh, reload] = useState(0);
  const revision = useRef(0);
  const cursor = state?.cursor;
  const enabled = state?.plugins.some(
    (item) => item.id === backend && item.enabled !== false,
  );
  const running = data?.some((t) => t.active);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const generation = revision.current;
    const timer = setTimeout(
      () =>
        void query<Task[]>("plugin.call", {
          plugin: backend,
          method: "tasks",
          params: {},
        }).then(
          (value) => {
            if (!cancelled && generation === revision.current) set(value);
          },
          (e) => {
            if (!cancelled) fail(errorMessage(e));
          },
        ),
      80,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, enabled, cursor, refresh]);
  useEffect(() => {
    if (!running) return;
    const handle = setInterval(() => reload((i) => i + 1), 2500);
    return () => clearInterval(handle);
  }, [running]);
  const sources = [...(here && enabled ? [here] : []), ...others];
  const projects = sources
    .filter((owner) => !device || device === owner.state.identity.nodeId)
    .flatMap((owner) =>
      owner.state.projects.map((project) => ({
        ...project,
        owner,
        key: JSON.stringify([owner.state.identity.nodeId, project.id]),
      })),
    );
  const project = projects.find((p) => p.key === projectKey);
  const target =
    project?.owner ??
    (device
      ? sources.find((s) => s.state.identity.nodeId === device)
      : sources[0]);
  const list = [
    ...(here && enabled
      ? (data ?? []).map((t) => asRow(t, here, !!connectionError))
      : []),
    ...others.flatMap((o) => o.tasks.map((t) => asRow(t, o, o.offline))),
  ];
  const visible = list.filter(
    (t) =>
      (!device || device === t.owner.state.identity.nodeId) &&
      (!project || (project.owner === t.owner && project.id === t.projectId)) &&
      (!kind || kind === frequency(t)) &&
      (!phase || phase === status(t)) &&
      [
        t.plan.title,
        ...t.plan.steps,
        t.agent.model,
        t.owner.name,
        t.owner.state.projects.find((p) => p.id === t.projectId)?.name,
        t.owner.state.chats.find((c) => c.id === t.source)?.title,
      ]
        .join(" ")
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
  );
  const task =
    selection === undefined && visible.length === 1
      ? visible[0]
      : visible.find((t) => t.uid === selection);
  const reset = () => {
    search("");
    chooseKind("");
    choosePhase("");
    chooseProject(undefined);
    selectDevice("");
    choose(undefined);
  };
  const refreshTasks = () => {
    fail("");
    reload((n) => n + 1);
    refreshOthers();
  };
  async function run(method: string, extra?: object) {
    if (!task || task.offline || writing.current) return;
    writing.current = true;
    working(true);
    fail("");
    try {
      const params = { id: task.id, version: task.version, ...extra };
      if (task.owner.peer !== selected) {
        const saved = await transport(local, task.owner.peer)<
          Task | { archived: true }
        >("plugin.call", { plugin: backend, method, params });
        commit(task.owner, task.id, "archived" in saved ? undefined : saved);
        return;
      }
      const saved = await plugin<Task | { archived: true }>(
        backend,
        method,
        params,
      );
      revision.current++;
      set((rows) =>
        rows?.flatMap((row) =>
          row.id !== task.id ? [row] : "archived" in saved ? [] : [saved],
        ),
      );
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      reload((n) => n + 1);
      working(false);
      writing.current = false;
    }
  }
  return (
    <>
      <div className="auto-top">
        <ProjectMenu
          projects={projects}
          selected={project}
          multiple={sources.length > 1}
          choose={(item) => {
            chooseProject(item?.key);
            choose(undefined);
          }}
        />
        {(others.length > 0 || device) && (
          <NativeSelect
            className="auto-device min-w-0 [&_select]:truncate"
            aria-label="Computer"
            value={device}
            onChange={(e) => {
              selectDevice(e.target.value);
              chooseProject(undefined);
              choose(undefined);
            }}
          >
            <NativeSelectOption value="">All computers</NativeSelectOption>
            {sources.map((s) => (
              <NativeSelectOption
                key={s.state.identity.nodeId}
                value={s.state.identity.nodeId}
              >
                {s.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        <Button
          size="icon-sm"
          className="ml-auto"
          variant="ghost"
          aria-label="Refresh"
          onClick={refreshTasks}
        >
          <RefreshCw />
        </Button>
        <Button
          size="sm"
          aria-label="Create task"
          disabled={
            !target ||
            ("offline" in target && !!target.offline) ||
            (target === here && !!connectionError)
          }
          onClick={() =>
            target && edit({ owner: target, projectId: project?.id })
          }
        >
          <Plus /> New
        </Button>
      </div>
      <Tabs section="scheduled">
        <Filters
          query={filter}
          search={search}
          filter={{ phase, kind }}
          apply={(value) => {
            choosePhase(value.phase);
            chooseKind(value.kind);
          }}
        />
      </Tabs>
      {(phase || kind) && (
        <div className="auto-chips">
          {phase && (
            <button type="button" onClick={() => choosePhase("")}>
              {phase}
              <X className="size-3" />
            </button>
          )}
          {kind && (
            <button type="button" onClick={() => chooseKind("")}>
              {kind}
              <X className="size-3" />
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="mx-4 wrap-anywhere text-danger">
          {error}{" "}
          <Button size="sm" variant="ghost" onClick={refreshTasks}>
            Reload
          </Button>
        </p>
      )}
      <div className="auto-body">
        <div className="auto-results">
          <table className="auto-table" aria-label="Scheduled tasks">
            <thead>
              <tr>
                <th scope="col">Task / Source</th>
                <th className="auto-type" scope="col">
                  Type
                </th>
                <th className="auto-time" scope="col">
                  Schedule
                </th>
                <th className="auto-status" scope="col">
                  Status
                </th>
                <th className="auto-details" scope="col">
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const Glyph =
                  row.plan.schedule.kind === "cron" ? Repeat : CalendarClock;
                const origin =
                  row.owner.state.chats.find((c) => c.id === row.source)
                    ?.title ?? "Chat unavailable";
                const name = row.owner.state.projects.find(
                  (p) => p.id === row.projectId,
                )?.name;
                const subtitle = [
                  row.offline && "Offline",
                  others.length > 0 && row.owner.name,
                  name,
                  origin,
                ]
                  .filter(Boolean)
                  .join(" · ");
                const steps =
                  row.plan.steps.length +
                  (row.plan.steps.length === 1 ? " step" : " steps");
                return (
                  <tr key={row.uid} data-selected={task?.uid === row.uid}>
                    <td>
                      <button
                        type="button"
                        className="auto-subject"
                        aria-pressed={task?.uid === row.uid}
                        onClick={() =>
                          choose(task?.uid === row.uid ? null : row.uid)
                        }
                      >
                        <Glyph className="size-4 shrink-0 text-muted-foreground" />
                        <span className="grid min-w-0 gap-1">
                          <span className="truncate font-medium">
                            {row.plan.title}
                          </span>
                          <span
                            className="truncate text-xs text-muted-foreground"
                            title={subtitle}
                          >
                            {subtitle}
                          </span>
                          <span className="auto-compact truncate text-xs text-muted-foreground">
                            {frequency(row)} · {when(row)} · {steps}
                          </span>
                        </span>
                      </button>
                    </td>
                    <td className="auto-type">
                      {frequency(row)}
                      <div className="mt-1">{steps}</div>
                    </td>
                    <td className="auto-time">
                      <div className="truncate">{when(row)}</div>
                      <div className="mt-1 truncate">{row.plan.timezone}</div>
                    </td>
                    <td className="auto-status">
                      <Status task={row} />
                    </td>
                    <td className="auto-details">
                      <ChevronRight className="size-4" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!visible.length && !error && (
            <div className="auto-empty">
              <CalendarPlus className="mx-auto size-6 text-muted-foreground" />
              {!sources.length ? (
                <>
                  <h2>Automations unavailable</h2>
                  <p>
                    Enable Automations on {selected ?? "this computer"} to
                    schedule agent turns.
                  </p>
                </>
              ) : !data && enabled ? (
                <h2>Loading tasks…</h2>
              ) : filter || project || phase || kind || device ? (
                <>
                  <h2>No matching tasks</h2>
                  <p>Try a different search or clear the filters.</p>
                  <Button size="sm" variant="outline" onClick={reset}>
                    Clear filters
                  </Button>
                </>
              ) : (
                <>
                  <h2>No tasks scheduled</h2>
                  <p>
                    Choose New to schedule a one-time or recurring task in a
                    chat with a completed agent reply.
                  </p>
                </>
              )}
            </div>
          )}
        </div>
        {task && (
          <div className="auto-inspector">
            <SourceContext.Provider value={task.owner}>
              {task.offline && (
                <p className="px-4 pt-3 text-xs text-muted-foreground">
                  Offline · Showing the last known state of {task.owner.name}
                </p>
              )}
              <Detail
                key={task.uid}
                task={task}
                close={() => choose(null)}
                run={run}
                edit={() => edit({ task, owner: task.owner })}
                busy={busy || task.offline}
                openChat={(id) => openChat(id, task.owner.peer)}
              />
            </SourceContext.Provider>
          </div>
        )}
      </div>
      {editor && (
        <SourceContext.Provider value={editor.owner}>
          <Editor
            initial={
              !editor.projectId && editor.owner.peer === selected
                ? source
                : undefined
            }
            projectId={editor.projectId}
            task={editor.task}
            close={(saved) => {
              edit(undefined);
              if (saved) {
                if (editor.owner.peer !== selected)
                  commit(editor.owner, saved.id, saved);
                else {
                  revision.current++;
                  set((rows) => [
                    saved,
                    ...(rows ?? []).filter((row) => row.id !== saved.id),
                  ]);
                }
                search("");
                choosePhase("");
                chooseKind("");
                choose(asRow(saved, editor.owner).uid);
                fail("");
                reload((i) => i + 1);
              }
            }}
          />
        </SourceContext.Provider>
      )}
    </>
  );
}
