import left from "@iconify-icons/ph/arrow-left";
import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import { CalendarClock } from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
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
} from "@inf.codes/ui-runtime";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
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
        Reload
      </Button>
    </div>
  );
}

function TaskList({ status, active }: { status: Status; active: boolean }) {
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
      className="flex min-h-0 flex-1 flex-col gap-2 p-3"
      aria-label={status === "active" ? "Active tasks" : "Archived tasks"}
    >
      <NativeSelect
        aria-label="Filter by chat"
        value={chatId}
        onChange={(event) => {
          filter(event.target.value);
          setCursors([]);
        }}
        className="w-full text-muted-foreground [&_select]:truncate"
      >
        <NativeSelectOption value="">All chats</NativeSelectOption>
        {state?.chats.map((chat) => (
          <NativeSelectOption key={chat.id} value={chat.id}>
            {chat.title}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <div
        key={cursors.at(-1) ?? 0}
        className="flex-1 overflow-y-auto overscroll-contain"
      >
        {error ? (
          <Failure message={error} retry={reload} />
        ) : !value ? (
          <p className="p-2 text-dim">Loading…</p>
        ) : value.items.length === 0 ? (
          <p className="p-2 text-[12px] text-dim">No {status} tasks</p>
        ) : (
          value.items.map((item) => (
            <Button
              variant="ghost"
              type="button"
              key={item.taskId}
              onClick={() =>
                area.open("inf.tasks-view/detail", { taskId: item.taskId })
              }
              className="h-auto w-full flex-col items-start gap-1 px-2 py-2.5 text-left"
            >
              <strong className="w-full truncate font-[550]">
                {item.title}
              </strong>
              <span className="flex w-full items-center gap-1.5 text-[11px] text-dim">
                <Badge
                  variant="secondary"
                  className="capitalize data-[priority=high]:text-brand"
                  data-priority={item.priority}
                >
                  {item.priority}
                </Badge>
                ·
                <span className="truncate">
                  {state?.chats.find((chat) => chat.id === item.chatId)?.title}
                </span>
              </span>
            </Button>
          ))
        )}
      </div>
      {(cursors.length > 0 || next) && (
        <footer className="flex items-center justify-between border-t border-line pt-2 text-[12px]">
          <Button
            variant="ghost"
            type="button"
            size="sm"
            disabled={!cursors.length}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            Previous
          </Button>
          <span className="text-dim">{cursors.length + 1}</span>
          <Button
            variant="ghost"
            type="button"
            size="sm"
            disabled={!next}
            onClick={() => next && setCursors([...cursors, next])}
          >
            Next
          </Button>
        </footer>
      )}
    </section>
  );
}

function TaskDetail({ params, active }: PageProps) {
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
    <section
      className="flex min-h-0 flex-1 flex-col items-start gap-3 overflow-y-auto overscroll-contain px-5 py-3"
      aria-label="Task details"
    >
      <Button
        variant="ghost"
        type="button"
        disabled={busy}
        onClick={area.back}
        className="py-1 text-[12px] text-dim hover:text-text"
      >
        <Icon glyph={left} size={14} /> Back
      </Button>
      {task && (
        <>
          <span className="text-[11px] text-dim">
            Task #{task.taskId} · {task.status}
          </span>
          <h2 className="max-w-full wrap-anywhere text-[16px] font-[600] leading-[1.4]">
            {task.title}
          </h2>
          <dl className="m-0 grid max-w-full gap-3">
            <div>
              <dt className="text-[11px] text-dim">Priority</dt>
              <dd className="m-0 capitalize">{task.priority}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-dim">Chat</dt>
              <dd className="m-0 wrap-anywhere">
                {state?.chats.find((chat) => chat.id === task.chatId)?.title ??
                  task.chatId}
              </dd>
            </div>
          </dl>
          <Button
            type="button"
            variant="outline"
            className="mt-1"
            disabled={busy}
            onClick={() => toggle(task)}
          >
            {task.status === "active" ? "Archive task" : "Restore task"}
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
      {!error && !task && <p className="text-dim">Loading…</p>}
    </section>
  );
}

function TaskSettings({ active }: PageProps) {
  const { state, selected } = useCore();
  return (
    <PriorityForm
      active={active}
      key={JSON.stringify([
        state?.identity.networkId,
        state?.identity.nodeId,
        selected,
      ])}
    />
  );
}

function PriorityForm({ active }: { active: boolean }) {
  const { plugin, error: offline } = useCore();
  const { value, error, reload } = useQuery<Preferences>(
    "preferences",
    {},
    active,
  );
  const [draft, setDraft] = useState<Preferences>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [savedRevision, setSaved] = useState<number>();
  const conflict =
    draft &&
    value &&
    draft.revision !== value.revision &&
    draft.priority !== value.priority;
  const canSave =
    draft &&
    value &&
    draft.priority !== value.priority &&
    !offline &&
    !busy &&
    !conflict;
  useEffect(() => {
    if (draft && draft.priority === value?.priority) setDraft(undefined);
  }, [draft, value?.priority]);
  async function save() {
    if (!draft || !canSave) return;
    setBusy(true);
    setFailure("");
    try {
      const saved = await plugin<Preferences>("inf.tasks", "setPreferences", {
        priority: draft.priority,
        expectedRevision: draft.revision,
      });
      setDraft(undefined);
      setSaved(saved.revision);
      reload();
    } catch (reason) {
      setFailure(errorMessage(reason));
      reload();
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="flex flex-col items-start gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h3 className="m-0 text-[15px] font-[550]">Tasks</h3>
      <p className="text-[12px] text-dim">
        Set the priority for new tasks created without an explicit priority.
      </p>
      {value && (
        <Label className="w-full flex-col items-stretch gap-1.5">
          Default priority
          <NativeSelect
            className="w-full"
            disabled={busy}
            value={draft?.priority ?? value.priority}
            onChange={(event) => {
              const priority = event.target.value as Priority;
              setDraft(
                priority === value.priority
                  ? undefined
                  : {
                      priority,
                      revision: draft?.revision ?? value.revision,
                    },
              );
              setSaved(undefined);
              setFailure("");
            }}
          >
            <NativeSelectOption value="high">High</NativeSelectOption>
            <NativeSelectOption value="normal">Normal</NativeSelectOption>
            <NativeSelectOption value="low">Low</NativeSelectOption>
          </NativeSelect>
        </Label>
      )}
      {(conflict || error || failure) && (
        <Failure
          message={
            conflict
              ? "Default priority changed on another device. Reload to discard your unsaved choice."
              : error || failure
          }
          retry={() => {
            if (conflict) setDraft(undefined);
            setFailure("");
            reload();
          }}
        />
      )}
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!canSave}>
          Save changes
        </Button>
        {savedRevision !== undefined && savedRevision === value?.revision && (
          <span role="status" className="text-brand">
            Saved
          </span>
        )}
      </div>
    </form>
  );
}

const sections = [
  ["scheduled", "Scheduled"],
  ["active", "Active"],
  ["archived", "Archive"],
  ["jobs", "Jobs"],
  ["settings", "Preferences"],
] as const;
type Section = (typeof sections)[number][0];

function Page({
  section,
  active,
  children,
}: {
  section: Section | "detail";
  active: boolean;
  children: ReactNode;
}) {
  const area = useArea(screens);
  const { selected } = useCore();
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
            aria-label="Close Automations"
            onClick={area.clear}
          >
            <Icon glyph={left} size={16} />
            Back
          </Button>
        </div>
        <h1 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <CalendarClock aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">Automations</span>
        </h1>
      </header>
      <div className="workspace-panels bg-canvas">
        <main
          className="mx-auto flex min-h-0 min-w-0 max-w-[86rem] flex-1 flex-col text-sm"
          aria-label="Automations"
        >
          <nav
            aria-label="Automation sections"
            className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line p-2 sm:px-4"
          >
            {sections.map(([key, label]) => (
              <Button
                key={key}
                variant="ghost"
                size="sm"
                className="text-muted-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground"
                aria-current={section === key ? "page" : undefined}
                onClick={() => area.open(`inf.tasks-view/${key}`)}
              >
                {label}
              </Button>
            ))}
            <span className="ml-auto hidden max-w-48 truncate px-2 text-xs text-muted-foreground md:block">
              {selected ?? "This computer"}
            </span>
          </nav>
          {section === "scheduled" ? (
            children
          ) : (
            <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col overflow-y-auto p-3 sm:p-5">
              {children}
            </div>
          )}
        </main>
      </div>
    </>
  );
}

export default defineView((ui) => {
  ui.slots.add("chat.widgets/v1", AutomationProposals);
  let navigate: Selection["openChat"] | undefined;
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
    const area = useArea(screens);
    useLayoutEffect(() => {
      navigate = (id, peer) => {
        area.clear();
        selection.openChat(id, peer);
      };
      return () => {
        navigate = undefined;
      };
    }, [selection, area]);
    return (
      <Button
        data-rail-key="inf.tasks-view/active"
        aria-label="Automations"
        aria-pressed={area.activeId?.startsWith("inf.tasks-view/")}
        title="Automations"
        variant="ghost"
        size="icon"
        className="relative isolate size-11 rounded-xl text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground md:size-9 md:rounded-lg"
        onClick={() => area.open(scheduled)}
      >
        <CalendarClock className="size-5" />
      </Button>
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
    render: (props) => (
      <Page section="detail" active={props.active}>
        <TaskDetail key={props.params.taskId} {...props} />
      </Page>
    ),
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
    id: "settings",
    render: (props) => (
      <Page section="settings" active={props.active}>
        <TaskSettings {...props} />
      </Page>
    ),
  });
  ui.pages.register({
    area: screens,
    id: "jobs",
    render: (props) => (
      <Page section="jobs" active={props.active}>
        <div className="empty:after:content-['Enable_Operations_to_manage_jobs.']">
          <Slot name="automations.jobs/v1" context={props} />
        </div>
      </Page>
    ),
  });
});
