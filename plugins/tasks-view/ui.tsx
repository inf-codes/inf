import left from "@iconify-icons/ph/arrow-left";
import tasks from "@iconify-icons/ph/list-checks";
import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import {
  defineView,
  errorMessage,
  Icon,
  type PageProps,
  useArea,
  useCore,
} from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";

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
const sidebar = "workbench.sidebar.pages/v1";
const settings = "settings.pages/v1";

function useQuery<T>(method: string, params: object, active: boolean) {
  const { plugin, state } = useCore();
  const [result, setResult] = useState<{
    key: string;
    value?: T;
    error?: string;
  }>();
  const [revision, setRevision] = useState(0);
  const input = JSON.stringify(params);
  const key = `${method}:${input}`;
  const cursor = state?.cursor;
  useEffect(() => {
    if (!active || cursor === undefined) return;
    let current = true;
    plugin<T>("inf.tasks", method, JSON.parse(input)).then(
      (value) => {
        if (current) setResult({ key, value });
      },
      (error) => {
        if (current) setResult({ key, error: errorMessage(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [active, cursor, plugin, key, input, method, revision]);
  return {
    value: result?.key === key ? result.value : undefined,
    error: result?.key === key ? result.error : undefined,
    reload: () => setRevision((n) => n + 1),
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
  const area = useArea(sidebar);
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
  const area = useArea(sidebar);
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
  const { plugin } = useCore();
  const { value, error, reload } = useQuery<Preferences>(
    "preferences",
    {},
    active,
  );
  const [draft, setDraft] = useState<Preferences>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [saved, setSaved] = useState(false);
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setFailure("");
    try {
      await plugin("inf.tasks", "setPreferences", {
        priority: draft.priority,
        expectedRevision: draft.revision,
      });
      setDraft(undefined);
      setSaved(true);
      reload();
    } catch (reason) {
      setFailure(errorMessage(reason));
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
              setDraft({
                priority: event.target.value as Priority,
                revision: draft?.revision ?? value.revision,
              });
              setSaved(false);
            }}
          >
            <NativeSelectOption value="high">High</NativeSelectOption>
            <NativeSelectOption value="normal">Normal</NativeSelectOption>
            <NativeSelectOption value="low">Low</NativeSelectOption>
          </NativeSelect>
        </Label>
      )}
      {(error || failure) && (
        <Failure
          message={error || failure}
          retry={() => {
            setDraft(undefined);
            setFailure("");
            reload();
          }}
        />
      )}
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!draft || busy}>
          Save changes
        </Button>
        {saved && (
          <span role="status" className="text-brand">
            Saved
          </span>
        )}
      </div>
    </form>
  );
}

export default defineView((ui) => {
  const prefs = ui.pages.register({
    id: "settings",
    area: settings,
    render: TaskSettings,
  });
  ui.navigation.add(settings, {
    id: "settings",
    label: "Tasks",
    page: prefs,
    order: 10,
  });
  ui.pages.register({
    id: "detail",
    area: sidebar,
    validate: (params) =>
      Object.keys(params).length === 1 &&
      typeof params.taskId === "number" &&
      Number.isSafeInteger(params.taskId) &&
      params.taskId > 0,
    render: (props) => <TaskDetail key={props.params.taskId} {...props} />,
  });
  for (const [status, label, order] of [
    ["active", "Active", 10],
    ["archived", "Archive", 20],
  ] as const) {
    const page = ui.pages.register({
      id: status,
      area: sidebar,
      render: ({ active }) => <TaskList active={active} status={status} />,
    });
    ui.navigation.add(sidebar, {
      id: status,
      group: "Tasks",
      icon: tasks,
      label,
      page,
      order,
    });
  }
});
