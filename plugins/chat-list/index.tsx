import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  type PluginContext,
  useChatService,
} from "@inf.codes/plugin-sdk";
import type { Turn } from "@inf.codes/plugin-sdk/chat";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { SelectField } from "@inf.codes/ui/components/select";
import { cn } from "@inf.codes/ui/lib/utils";
import {
  Archive,
  CalendarDays,
  ChevronDown,
  Folder,
  Folders,
  History,
  MessageCirclePlus,
  MonitorSmartphone,
  Search,
  WifiOff,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { type ChatRow, chats } from "../chats/model";
import { useComputers } from "../devices/display";
import { projects } from "../projects/model";
import {
  useWorkbench,
  type Navigation as WorkbenchNavigation,
} from "../workbench/context";
import { ChatActions } from "./actions";
import {
  type ProjectRow,
  projectChoices,
  projectKey,
  searchChats,
  unassigned,
} from "./filters";
import { SubagentRows } from "./subagents";

export { chats, searchChats };

type Navigation = Pick<
  WorkbenchNavigation,
  "selected" | "select" | "newChat"
> & {
  turnFor?: (row: ChatRow) => Turn | undefined;
  dispatch?: PluginContext["dispatch"];
};

function Group({
  group,
  rows,
  names,
  selected,
  select,
  turnFor,
  dispatch,
}: Navigation & {
  group: "today" | "earlier";
  rows: ChatRow[];
  names: ReadonlyMap<string, string>;
}) {
  const { t, i18n } = useTranslation("chat-list");
  const computer = useComputers();
  const [collapsed, setCollapsed] = useState(false);
  const listId = useId();
  if (!rows.length) return null;
  const Icon = group === "today" ? CalendarDays : History;
  const time = new Intl.DateTimeFormat(
    i18n.language,
    group === "today"
      ? { timeStyle: "short" }
      : { month: "short", day: "numeric" },
  );

  return (
    <div>
      <Button
        variant="ghost"
        aria-expanded={!collapsed}
        aria-controls={listId}
        className="h-8 w-full gap-2 rounded-md px-2.5 text-[11px] font-medium text-muted-foreground aria-expanded:bg-transparent"
        onClick={() => setCollapsed(!collapsed)}
      >
        <Icon className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
        {t(group)}
        <span className="h-px flex-1 bg-border" />
        <ChevronDown
          strokeWidth={1.6}
          aria-hidden="true"
          className={collapsed ? "size-3.5 -rotate-90" : "size-3.5"}
        />
      </Button>
      <ul id={listId} hidden={collapsed} className="space-y-0.5">
        {rows.map((row) => {
          const { nodeId, item, key, online } = row;
          const project = names.get(projectKey(row));
          const turn = turnFor?.(row);
          const active =
            selected?.nodeId === nodeId &&
            selected.id === item.id &&
            !selected.subagent;
          const machine = computer(nodeId);
          const Device = online ? (project ? Folder : machine.Icon) : WifiOff;
          return (
            <li key={key} className="relative min-w-0">
              <ChatActions row={row}>
                <Button
                  type="button"
                  aria-keyshortcuts="Shift+F10"
                  variant="ghost"
                  aria-current={active ? "true" : undefined}
                  className={cn(
                    "h-auto min-h-14 w-full flex-col items-stretch gap-1 rounded-md pl-2.5 pr-11 md:pointer-fine:pr-9 py-2 text-left text-[13px] font-normal whitespace-normal",
                    active ? "bg-accent hover:bg-accent" : "hover:bg-accent/65",
                  )}
                  onClick={() => select({ nodeId, id: item.id })}
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                    <Device
                      className="size-3"
                      strokeWidth={1.6}
                      aria-hidden="true"
                    />
                    {project && (
                      <>
                        <span className="max-w-[44%] truncate" title={project}>
                          {project}
                        </span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    <span className="truncate" title={machine.fullName}>
                      {machine.label}
                    </span>
                    {online && turn?.status === "queued" && (
                      <span className="shrink-0">{t("queued")}</span>
                    )}
                    {!online && (
                      <span className="shrink-0">{t("offline")}</span>
                    )}
                    <time
                      className="ml-auto shrink-0 tabular-nums"
                      dateTime={new Date(item.updatedAt).toISOString()}
                    >
                      {time.format(item.updatedAt)}
                    </time>
                  </span>
                  <span
                    dir="auto"
                    className={cn(
                      "truncate leading-5",
                      !!turn?.subagents?.length && "mr-14",
                    )}
                    title={item.title}
                  >
                    {item.title}
                  </span>
                </Button>
              </ChatActions>
              {!!turn?.subagents?.length && (
                <SubagentRows
                  key={turn.id}
                  dispatch={dispatch}
                  row={row}
                  turn={turn}
                  selected={selected}
                  select={select}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const selectStyle =
  "h-8 w-full rounded-md text-[13px] text-muted-foreground max-md:h-10";

export function Sidebar({
  list,
  nodes,
  projects: allProjects = [],
  newChat,
  ...navigation
}: Navigation & { list: ChatRow[]; nodes: string[]; projects?: ProjectRow[] }) {
  const { t } = useTranslation("chat-list");
  const computer = useComputers();
  const [query, setQuery] = useState("");
  const [selectedComputer, setComputer] = useState("");
  const [project, setProject] = useState("");
  const [archived, setArchived] = useState(false);
  const target = nodes.includes(selectedComputer) ? selectedComputer : "";
  const available = useMemo(
    () => projectChoices(allProjects, target),
    [allProjects, target],
  );
  const names = useMemo(
    () => new Map(available.map(({ key, item }) => [key, item.name])),
    [available],
  );
  const chosen = available.find(({ key }) => key === project);
  const projectFilter =
    chosen?.key ?? (project === unassigned ? unassigned : "");
  const filtered = searchChats(list, query, target, {
    archived,
    project: projectFilter,
    names,
    computerName: (id) => computer(id).label,
  });
  const midnight = new Date().setHours(0, 0, 0, 0);
  const today = filtered.filter(({ item }) => item.updatedAt >= midnight);
  const earlier = filtered.filter(({ item }) => item.updatedAt < midnight);
  const hasFilters = !!(query.trim() || target || projectFilter);

  function reset() {
    setComputer("");
    setProject("");
    setQuery("");
  }

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col text-[13px]"
      aria-label={t("chats")}
    >
      <div className="flex shrink-0 items-center gap-1 px-1.5 pt-1.5 pb-1">
        <Button
          type="button"
          variant="ghost"
          className="h-10 min-w-0 flex-1 justify-start gap-2 rounded-md px-2.5 text-[13px] md:pointer-fine:h-9"
          onClick={() => {
            setArchived(false);
            setQuery("");
            if (newChat)
              newChat(chosen?.nodeId ?? (target || undefined), chosen?.item.id);
            else navigation.select(null);
          }}
        >
          <MessageCirclePlus strokeWidth={1.6} aria-hidden="true" />
          <span className="truncate">{t("newChat")}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          aria-pressed={archived}
          className="h-10 gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground md:pointer-fine:h-8"
          onClick={() => setArchived(!archived)}
        >
          <Archive className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
          {t("archiveTab")}
        </Button>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-1.5 [@media(min-height:440px)]:shrink-0">
        <SelectField
          aria-label={t("computer")}
          className={selectStyle}
          variant="ghost"
          size="sm"
          value={target}
          onValueChange={(next) => {
            setComputer(next);
            if (next && chosen?.nodeId !== next && project !== unassigned)
              setProject("");
          }}
          items={[
            {
              value: "",
              label: t("allDevices"),
              icon: (
                <MonitorSmartphone className="size-3.5" aria-hidden="true" />
              ),
            },
            ...nodes.map((node) => {
              const { Icon, label } = computer(node);
              return {
                value: node,
                label,
                icon: <Icon className="size-3.5" aria-hidden="true" />,
              };
            }),
          ]}
        />
        <SelectField
          aria-label={t("project")}
          className={selectStyle}
          variant="ghost"
          size="sm"
          value={projectFilter}
          onValueChange={setProject}
          items={[
            {
              value: "",
              label: t("allProjects"),
              icon: <Folders className="size-3.5" aria-hidden="true" />,
            },
            {
              value: unassigned,
              label: t("noProject"),
              icon: <Folder className="size-3.5" aria-hidden="true" />,
            },
            ...available.map(({ key, item, nodeId }) => ({
              value: key,
              label: target
                ? item.name
                : `${item.name} · ${computer(nodeId).label}`,
              icon: <Folder className="size-3.5" aria-hidden="true" />,
            })),
          ]}
        />
        <div className="relative mx-1 mt-1.5 mb-2">
          <Search
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.6}
            aria-hidden="true"
          />
          <Input
            type="search"
            value={query}
            className="h-10 rounded-md border-transparent bg-foreground/5 pl-7 text-base md:h-8 md:text-[13px] dark:bg-foreground/5"
            aria-label={t(archived ? "searchArchive" : "search")}
            placeholder={t(archived ? "searchArchive" : "search")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </div>
      <div className="min-h-14 flex-1 space-y-3 overflow-y-auto overscroll-contain px-1.5 pb-3">
        {!filtered.length && (
          <div className="px-2.5 py-3 text-xs text-muted-foreground">
            <p role="status">
              {t(
                query.trim()
                  ? "noResults"
                  : archived
                    ? "emptyArchive"
                    : projectFilter === unassigned
                      ? "emptyUnassigned"
                      : projectFilter
                        ? "emptyProject"
                        : target
                          ? "emptyDevice"
                          : "emptyList",
              )}
            </p>
            {hasFilters && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-ml-2 mt-1 h-10 text-xs md:h-8"
                onClick={reset}
              >
                {t("clear")}
              </Button>
            )}
          </div>
        )}
        <Group group="today" rows={today} names={names} {...navigation} />
        <Group group="earlier" rows={earlier} names={names} {...navigation} />
      </div>
    </section>
  );
}

function ChatList({ state, dispatch }: PluginContext) {
  const { selected, select, newChat } = useWorkbench();
  const service = useChatService();
  const list = useMemo(() => chats({ state, dispatch }), [state, dispatch]);
  const projectRows = useMemo(
    () => projects({ state, dispatch }),
    [state, dispatch],
  );
  const nodes = Object.keys(state.nodes).sort();
  return (
    <Sidebar
      list={list}
      nodes={nodes}
      projects={projectRows}
      selected={selected}
      select={select}
      newChat={newChat}
      dispatch={dispatch}
      turnFor={({ nodeId, item }) => service?.turn(state, nodeId, item.id)}
    />
  );
}

export default {
  id: "chat-list",
  slot: "primarySidebar",
  optional: true,
  Component: ChatList,
} satisfies Plugin;
