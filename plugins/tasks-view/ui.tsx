import left from "@iconify-icons/ph/arrow-left";
import pulse from "@iconify-icons/ph/pulse";
import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import {
  CalendarClock,
  Check,
  ChevronRight,
  RefreshCw,
  SlidersHorizontal,
} from "@inf.codes/ui/components/icons";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import {
  defineView,
  errorMessage,
  Icon,
  type PageProps,
  type Selection,
  Slot,
  useArea,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { type Section, Tabs } from "./board";
import { Manager } from "./manager";
import { AutomationProposals } from "./proposal";

type Status = "active" | "archived";
type Priority = "high" | "normal" | "low";
type Task = {
  taskId: number;
  title: string;
  chatId: string;
  priority: Priority;
  status: Status;
  revision: number;
};
type Preferences = { priority: Priority; revision: number };
type Page = { items: Task[]; nextCursor: number | null };
const screens = "workbench.pages/v1";

function useQuery<T>(method: string, params: object, active: boolean) {
  const { query, state, error: offline } = useCore();
  const [result, setResult] = useState<{
    key: string;
    value?: T;
    error?: string;
  }>();
  const input = JSON.stringify(params);
  const key = JSON.stringify([
    state?.identity.networkId,
    state?.identity.nodeId,
    method,
    input,
  ]);
  const read = useCallback(
    () =>
      query<T>("plugin.call", {
        plugin: "inf.tasks",
        method,
        params: JSON.parse(input),
      }),
    [query, method, input, key],
  );
  const reload = useSettingsRefresh({
    enabled: active && !!state && !offline,
    cursor: state?.cursor,
    read,
    onData: (value) => setResult({ key, value }),
    onError: (reason) =>
      setResult((last) => ({
        key,
        value: last?.key === key ? last.value : undefined,
        error: errorMessage(reason),
      })),
  });
  return {
    value: result?.key === key ? result.value : undefined,
    error: result?.key === key ? result.error : undefined,
    reload,
  };
}

function Failure({ message, retry }: { message: string; retry(): void }) {
  const { t: tr } = useI18n("ui");
  return (
    <div className="my-2 text-[12px]">
      <p role="alert" className="wrap-anywhere text-danger">
        {message}
      </p>
      <Button
        variant="ghost"
        className="mt-1 text-brand"
        type="button"
        onClick={retry}
      >
        {tr("Reload")}
      </Button>
    </div>
  );
}

function TaskList({ status, active }: { status: Status; active: boolean }) {
  const { t: tr } = useI18n("ui");
  const area = useArea(screens);
  const { state } = useCore();
  const [chatId, filter] = useState("");
  const [cursors, setCursors] = useState<number[]>([]);
  const { value, error, reload } = useQuery<Page>(
    "list",
    {
      status,
      chatId: chatId || undefined,
      cursor: cursors.at(-1),
      limit: 10,
    },
    active,
  );
  const next = value?.nextCursor;
  return (
    <section
      className="flex min-h-0 flex-1 flex-col"
      aria-label={
        status === "active" ? tr("Active tasks") : tr("Archived tasks")
      }
    >
      <Tabs section={status}>
        <NativeSelect
          aria-label={tr("Filter by chat")}
          value={chatId}
          onChange={(event) => {
            filter(event.target.value);
            setCursors([]);
          }}
          className="min-w-0 max-w-64 flex-1 text-muted-foreground [&_select]:truncate"
        >
          <NativeSelectOption value="">{tr("All chats")}</NativeSelectOption>
          {state?.chats.map((chat) => (
            <NativeSelectOption key={chat.id} value={chat.id}>
              {chat.title}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {status === "active" && active && (
          <PriorityMenu
            key={JSON.stringify([
              state?.identity.networkId,
              state?.identity.nodeId,
            ])}
          />
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={tr("Refresh")}
          onClick={() => reload()}
        >
          <RefreshCw />
        </Button>
      </Tabs>
      <div key={cursors.at(-1) ?? 0} className="auto-results">
        <table
          className="auto-table"
          aria-label={
            status === "active" ? tr("Active tasks") : tr("Archived tasks")
          }
        >
          <thead>
            <tr>
              <th className="auto-id" scope="col">
                ID
              </th>
              <th scope="col">{tr("Task / Chat")}</th>
              <th className="auto-status" scope="col">
                {tr("Priority")}
              </th>
              <th className="auto-details" scope="col">
                <span className="sr-only">{tr("Details")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {value?.items.map((item) => (
              <tr key={item.taskId}>
                <td className="auto-id">#{item.taskId}</td>
                <td>
                  <button
                    type="button"
                    className="auto-subject"
                    onClick={() =>
                      area.open("inf.tasks-view/detail", {
                        taskId: item.taskId,
                      })
                    }
                  >
                    <span className="grid min-w-0 gap-1">
                      <span className="truncate font-medium">{item.title}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {state?.chats.find((chat) => chat.id === item.chatId)
                          ?.title ?? tr("Chat unavailable")}
                      </span>
                    </span>
                  </button>
                </td>
                <td className="auto-status">
                  <Badge
                    variant="secondary"
                    className="capitalize data-[priority=high]:text-brand"
                    data-priority={item.priority}
                  >
                    {tr(item.priority)}
                  </Badge>
                </td>
                <td className="auto-details">
                  <ChevronRight className="size-4" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {error ? (
          <div className="auto-empty">
            <Failure message={error} retry={reload} />
          </div>
        ) : !value ? (
          <p className="auto-empty text-dim">{tr("Loading…")}</p>
        ) : (
          !value.items.length && (
            <div className="auto-empty">
              <h2>
                {tr(
                  status === "active" ? "No active tasks" : "No archived tasks",
                )}
              </h2>
              <p>
                {chatId
                  ? tr("Choose another chat or show tasks from all chats.")
                  : status === "active"
                    ? tr(
                        "Tasks created by plugins appear here until you archive them.",
                      )
                    : tr(
                        "Archived tasks appear here. Restore one to move it back to Active.",
                      )}
              </p>
            </div>
          )
        )}
      </div>
      {(cursors.length > 0 || next) && (
        <footer className="flex items-center justify-center gap-3 border-t border-line p-2 text-xs">
          <Button
            variant="ghost"
            type="button"
            size="sm"
            disabled={!cursors.length}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            {tr("Previous")}
          </Button>
          <span className="text-dim">{cursors.length + 1}</span>
          <Button
            variant="ghost"
            type="button"
            size="sm"
            disabled={!next}
            onClick={() => next && setCursors([...cursors, next])}
          >
            {tr("Next")}
          </Button>
        </footer>
      )}
    </section>
  );
}

function TaskDetail({ params, active }: PageProps) {
  const { t: tr } = useI18n("ui");
  const area = useArea(screens);
  const { plugin, state } = useCore();
  const { value: task, error, reload } = useQuery<Task>("get", params, active);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  async function toggle(item: Task) {
    setBusy(true);
    setFailure("");
    try {
      await plugin("inf.tasks", "setStatus", {
        taskId: item.taskId,
        expectedRevision: item.revision,
        status: item.status === "active" ? "archived" : "active",
      });
      area.back();
    } catch (reason) {
      setFailure(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page section="detail" active={active} backDisabled={busy}>
      <section
        className="flex min-h-0 flex-1 flex-col items-start gap-3 overscroll-contain"
        aria-label={tr("Task details")}
      >
        {task && (
          <>
            <span className="text-xs text-muted-foreground">
              {tr("Task #")}
              {task.taskId} · {tr(task.status)}
            </span>
            <h2 className="ui-title max-w-full wrap-anywhere">{task.title}</h2>
            <dl className="m-0 grid w-full gap-3 text-sm">
              <div>
                <dt className="mb-1 text-xs text-muted-foreground">
                  {tr("Priority")}
                </dt>
                <dd className="m-0 capitalize">{tr(task.priority)}</dd>
              </div>
              <div>
                <dt className="mb-1 text-xs text-muted-foreground">
                  {tr("Chat")}
                </dt>
                <dd className="m-0 wrap-anywhere">
                  {state?.chats.find((chat) => chat.id === task.chatId)
                    ?.title ?? task.chatId}
                </dd>
              </div>
            </dl>
            <Button
              type="button"
              variant="outline"
              className="mt-1 min-h-11 md:pointer-fine:min-h-8"
              disabled={busy}
              onClick={() => toggle(task)}
            >
              {task.status === "active"
                ? tr("Archive task")
                : tr("Restore task")}
            </Button>
          </>
        )}
        {(error || failure) && (
          <Failure
            message={error || failure}
            retry={() => {
              setFailure("");
              reload();
            }}
          />
        )}
        {!error && !task && <p className="text-dim">{tr("Loading…")}</p>}
      </section>
    </Page>
  );
}

function PriorityMenu() {
  const { t: tr } = useI18n("ui");
  const { plugin, error: offline } = useCore();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState<Priority>();
  const [failure, setFailure] = useState("");
  const { value, error, reload } = useQuery<Preferences>(
    "preferences",
    {},
    open,
  );
  async function change(priority: Priority) {
    if (!value || saving || offline || error) return;
    if (value.priority === priority) return setOpen(false);
    setSaving(priority);
    setFailure("");
    try {
      await plugin<Preferences>("inf.tasks", "setPreferences", {
        priority,
        expectedRevision: value.revision,
      });
      setOpen(false);
    } catch (reason) {
      const message = errorMessage(reason);
      setFailure(
        /revision_conflict|Value was changed/.test(message)
          ? "Default priority changed on another device. Check the latest value and choose again."
          : message,
      );
    } finally {
      setSaving(undefined);
      reload();
    }
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!saving) {
          setOpen(next);
          setFailure("");
        }
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={tr("Default priority")}
            title={tr("Default priority")}
          />
        }
      >
        <SlidersHorizontal />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 gap-0">
        <PopoverTitle className="px-2 pt-1 text-[13px]">
          {tr("Default priority")}
        </PopoverTitle>
        <PopoverDescription className="px-2 pt-1 pb-2 text-xs">
          {tr("Applies to new tasks when the agent leaves priority unset.")}
        </PopoverDescription>
        {value
          ? (["high", "normal", "low"] as const).map((priority) => (
              <Button
                key={priority}
                variant="ghost"
                size="sm"
                className="justify-between pointer-coarse:min-h-11"
                disabled={!!saving || !!offline || !!error}
                aria-pressed={(saving ?? value.priority) === priority}
                onClick={() => void change(priority)}
              >
                {tr(priority[0].toUpperCase() + priority.slice(1))}
                {(saving ?? value.priority) === priority && <Check />}
              </Button>
            ))
          : !error &&
            !offline && (
              <p role="status" className="p-2 text-muted-foreground text-xs">
                {tr("Loading…")}
              </p>
            )}
        {(error || failure || offline) && (
          <Failure
            message={error || failure || offline || ""}
            retry={() => {
              setFailure("");
              reload();
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function Page({
  section,
  active,
  backDisabled,
  children,
}: {
  section: Section;
  active: boolean;
  backDisabled?: boolean;
  children: ReactNode;
}) {
  const { t: tr } = useI18n("ui");
  const area = useArea(screens);
  useEffect(() => {
    if (!active) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector('[role="dialog"], [role="listbox"]')
      )
        return;
      event.preventDefault();
      area.clear();
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [active, area]);
  return (
    <>
      <header className="workspace-titlebar" data-tauri-drag-region="">
        <div className="workspace-navigation">
          <Button
            variant="ghost"
            size="sm"
            className="h-9 gap-1 px-2 text-muted-foreground md:h-7"
            aria-label={tr(section === "detail" ? "Back" : "Close Automations")}
            disabled={backDisabled}
            onClick={section === "detail" ? area.back : area.clear}
          >
            <Icon glyph={left} size={16} />
            {tr("Back")}
          </Button>
        </div>
        <h1 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <CalendarClock aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{tr("Automations")}</span>
        </h1>
      </header>
      <div className="workspace-panels bg-canvas">
        <main
          className="auto-board min-h-0 min-w-0 flex-1"
          aria-label={tr("Automations")}
        >
          {section === "scheduled" ||
          section === "active" ||
          section === "archived" ? (
            children
          ) : (
            <>
              <Tabs section={section} />
              <div
                className={
                  section === "jobs"
                    ? "min-h-0 flex-1 overflow-y-auto"
                    : "mx-auto flex min-h-0 w-full max-w-[calc(var(--column,752px)+2*var(--board-inset,20px))] flex-1 flex-col overflow-y-auto p-[var(--board-inset,20px)] text-sm"
                }
              >
                {children}
              </div>
            </>
          )}
        </main>
      </div>
    </>
  );
}

export default defineView((ui) => {
  ui.slots.add("chat.widgets/v1", AutomationProposals);
  let navigate: Selection["openChat"] | undefined;
  let ask: (() => void) | undefined;
  const scheduled = ui.pages.register({
    area: screens,
    id: "scheduled",
    validate: (p) =>
      Object.keys(p).every(
        (k) => k === "source" && typeof p.source === "string",
      ),
    render: ({ params, active }) => (
      <Page section="scheduled" active={active}>
        {active && (
          <Manager
            key={params.source}
            source={
              typeof params.source === "string" ? params.source : undefined
            }
            create={!!params.source}
            openChat={(id, peer) => navigate?.(id, peer)}
          />
        )}
      </Page>
    ),
  });
  ui.slots.add<Selection>("workbench.tools/v1", function Launcher(selection) {
    const { t: tr } = useI18n("ui");
    const area = useArea(screens);
    const { state } = useCore();
    const waiting = state?.turns.some(
      (t) =>
        t.chatId === selection.chat?.id && t.status === "waiting_for_input",
    );
    useLayoutEffect(() => {
      navigate = (id, peer) => {
        area.clear();
        selection.openChat(id, peer);
      };
      ask = () => {
        area.clear();
        selection.closeRepository?.();
        if (selection.rightPanel?.compact) selection.rightPanel.show();
        if (
          (!selection.chat && !selection.draft) ||
          selection.chat?.archived ||
          waiting
        )
          selection.newChat?.(selection.workspace?.id);
        requestAnimationFrame(() =>
          window.dispatchEvent(new Event("inf:ask-automation")),
        );
      };
      return () => {
        ask = undefined;
        navigate = undefined;
      };
    }, [selection, area, waiting]);
    return (
      <>
        {selection.statusBar?.end(
          <Button
            data-status-tasks=""
            variant="ghost"
            size="sm"
            className="gap-1.5 px-1.5 text-xs font-normal text-muted-foreground"
            title={tr("Active tasks")}
            aria-pressed={area.activeId === "inf.tasks-view/active"}
            onClick={() =>
              area.activeId === "inf.tasks-view/active"
                ? area.back()
                : area.open("inf.tasks-view/active")
            }
          >
            <Icon glyph={pulse} size={14} />
            {tr("Tasks")}
          </Button>,
        )}
        <Button
          data-rail-key="inf.tasks-view/active"
          aria-label={tr("Automations")}
          aria-pressed={area.activeId?.startsWith("inf.tasks-view/")}
          title={tr("Automations")}
          variant="ghost"
          size="icon"
          className="relative isolate size-11 rounded-xl text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground md:size-9 md:rounded-lg"
          onClick={() => area.open(scheduled)}
        >
          <CalendarClock className="size-5" />
        </Button>
      </>
    );
  });
  ui.pages.register({
    id: "detail",
    area: screens,
    validate: (params) =>
      Object.keys(params).length === 1 &&
      typeof params.taskId === "number" &&
      Number.isSafeInteger(params.taskId) &&
      params.taskId > 0,
    render: (props) => <TaskDetail key={props.params.taskId} {...props} />,
  });
  for (const status of ["active", "archived"] as const) {
    ui.pages.register({
      area: screens,
      id: status,
      render: ({ active }) => (
        <Page section={status} active={active}>
          <TaskList active={active} status={status} />
        </Page>
      ),
    });
  }
  ui.pages.register({
    area: screens,
    id: "jobs",
    render: (props) => (
      <Page section="jobs" active={props.active}>
        <div className="empty:after:content-['Enable_Operations_to_manage_jobs.']">
          <Slot
            name="automations.jobs/v1"
            context={{ ...props, askInChat: () => ask?.() }}
          />
        </div>
      </Page>
    ),
  });
});
