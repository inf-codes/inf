import { useTranslation } from "@inf.codes/i18n";
import {
  type Plugin,
  type PluginContext,
  PluginSlot,
  useChatService,
} from "@inf.codes/plugin-sdk";
import type { AgentInfo, Turn } from "@inf.codes/plugin-sdk/chat";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { Selection } from "@inf.codes/ui/components/selection";
import { Switch } from "@inf.codes/ui/components/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { cn } from "@inf.codes/ui/lib/utils";
import {
  Archive,
  Bot,
  ChevronDown,
  Folder,
  Folders,
  MessageCirclePlus,
  MessagesSquare,
  MonitorSmartphone,
  Search,
  Trash2,
  WifiOff,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { AgentMark } from "../chat-renderer/agent-status";
import { type ChatRow, chats } from "../chats/model";
import { useComputers } from "../devices/display";
import { projects } from "../projects/model";
import {
  notices,
  pluginId as notifications,
} from "../push-notifications/model";
import {
  useWorkbench,
  type Navigation as WorkbenchNavigation,
} from "../workbench/context";
import { ChatActions } from "./actions";
import { confirmation, useDeleteConfirmation } from "./confirmation";
import {
  type ProjectRow,
  projectChoices,
  projectKey,
  searchChats,
  unassigned,
} from "./filters";
import { FooterActions } from "./footer";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { SubagentRows } from "./subagents";

export { chats, searchChats };

type Navigation = Pick<
  WorkbenchNavigation,
  "selected" | "select" | "newChat"
> & {
  turnFor?: (row: ChatRow) => Turn | undefined;
  agents?: ReadonlyMap<string, ReadonlyMap<string, AgentInfo>>;
  unread?: ReadonlySet<string>;
  dispatch?: PluginContext["dispatch"];
};

function LastAgent({ id, agent }: { id: string; agent?: AgentInfo }) {
  const { t } = useTranslation("chat-list");
  const label = t("lastAgent", { name: agent?.name.trim() || id });
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span role="img" aria-label={label} />}
        className="inline-flex size-3.5 shrink-0 items-center justify-center [&_svg]:size-3.5"
      >
        {agent?.icon ?? <Bot aria-hidden="true" />}
      </TooltipTrigger>
      <TooltipContent
        role="tooltip"
        className="max-w-[min(18rem,90vw)] [overflow-wrap:anywhere]"
      >
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function Group({
  group,
  rows,
  names,
  selected,
  select,
  turnFor,
  agents,
  unread,
  dispatch,
}: Navigation & {
  group: "today" | "earlier";
  rows: ChatRow[];
  names: ReadonlyMap<string, string>;
}) {
  const { t, i18n } = useTranslation("chat-list");
  const { t: renderer } = useTranslation("chat-renderer");
  const computer = useComputers();
  const [collapsed, setCollapsed] = useState(false);
  const listId = useId();
  if (!rows.length) return null;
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
        className="h-8 w-full gap-2 rounded-md px-2.5 text-xs font-semibold text-muted-foreground aria-expanded:bg-transparent"
        onClick={() => setCollapsed(!collapsed)}
      >
        {t(group)}
        <span
          aria-hidden="true"
          className="mr-auto text-xs font-normal tabular-nums"
        >
          {rows.length}
        </span>
        <ChevronDown
          strokeWidth={1.6}
          aria-hidden="true"
          className={cn(
            "size-3.5 motion-safe:transition-transform ease-ui",
            collapsed && "-rotate-90",
          )}
        />
      </Button>
      <ul id={listId} hidden={collapsed} className="ui-reveal space-y-0.5">
        {rows.map((row) => {
          const { nodeId, item, key, online } = row;
          const project = names.get(projectKey(row));
          const turn = turnFor?.(row);
          const provider = turn?.lastRunProvider;
          const status =
            online &&
            turn &&
            turn.status !== "completed" &&
            turn.status !== "queued"
              ? turn.status
              : undefined;
          const statusLabel = status
            ? renderer(turn?.question ? "status.question" : `status.${status}`)
            : undefined;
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
                  aria-keyshortcuts="Shift+F10 ContextMenu"
                  variant="ghost"
                  aria-current={active ? "true" : undefined}
                  className={cn(
                    "relative isolate h-auto min-h-14 w-full flex-col items-stretch gap-0.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium whitespace-normal",
                    !active && "hover:bg-accent/65",
                  )}
                  onClick={() => select({ nodeId, id: item.id })}
                >
                  {active && <Selection group="current-chat" />}
                  <span className="flex min-w-0 items-center gap-1.5 leading-5">
                    {unread?.has(key) && (
                      <span className="size-1.5 shrink-0 rounded-full bg-primary">
                        <span className="sr-only">{t("unread")}</span>
                      </span>
                    )}
                    <span dir="auto" className="truncate" title={item.title}>
                      {item.title}
                    </span>
                    {status && (
                      <span
                        className="shrink-0 text-muted-foreground"
                        title={statusLabel}
                      >
                        <span className="sr-only">{statusLabel}</span>
                        <AgentMark
                          status={status === "cancelling" ? "running" : status}
                          online={online}
                        />
                      </span>
                    )}
                  </span>
                  <span
                    className={cn(
                      "@container/metadata flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground",
                      !!turn?.subagents?.length && "mr-14",
                    )}
                  >
                    <Device
                      className="size-3"
                      strokeWidth={1.6}
                      aria-hidden="true"
                    />
                    <span className="@container/device flex min-w-0 flex-1 items-center gap-1.5">
                      {project && (
                        <>
                          <span
                            className="max-w-1/2 truncate @max-[5rem]/device:sr-only"
                            title={project}
                          >
                            {project}
                          </span>
                          <span
                            aria-hidden="true"
                            className="@max-[5rem]/device:hidden"
                          >
                            ·
                          </span>
                        </>
                      )}
                      <span className="truncate" title={machine.fullName}>
                        {machine.label}
                      </span>
                    </span>
                    {online && turn?.status === "queued" && (
                      <span className="shrink-0">{t("queued")}</span>
                    )}
                    {!online && (
                      <span className="shrink-0 @max-[11rem]/metadata:sr-only">
                        {t("offline")}
                      </span>
                    )}
                    {provider && (
                      <LastAgent
                        id={provider}
                        agent={agents?.get(nodeId)?.get(provider)}
                      />
                    )}
                    <time
                      className="shrink-0 tabular-nums"
                      dateTime={new Date(item.updatedAt).toISOString()}
                    >
                      {time.format(item.updatedAt)}
                    </time>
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
  "h-8 w-full rounded-md text-(length:--text-ui) text-muted-foreground max-md:h-10";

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
      className="flex min-h-0 min-w-0 flex-1 flex-col text-(length:--text-ui)"
      aria-label={t("chats")}
    >
      <div className="flex shrink-0 items-center gap-2 px-3 pt-3 pb-2">
        <Button
          type="button"
          variant="outline"
          className="h-10 min-w-0 flex-1 justify-start gap-2 bg-card px-3 text-sm md:pointer-fine:h-9"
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
          className="h-10 gap-1.5 px-2 text-xs font-medium text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground md:pointer-fine:h-9"
          onClick={() => setArchived(!archived)}
        >
          <Archive className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
          {t("archiveTab")}
        </Button>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-3 [@media(min-height:440px)]:shrink-0">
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
        <div className="relative mt-2 mb-3">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.6}
            aria-hidden="true"
          />
          <Input
            type="search"
            value={query}
            className="h-10 border-transparent bg-muted pl-9 text-base md:h-9 md:text-(length:--text-ui)"
            aria-label={t(archived ? "searchArchive" : "search")}
            placeholder={t(archived ? "searchArchive" : "search")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </div>
      <div className="min-h-14 flex-1 space-y-4 overflow-y-auto overscroll-contain px-2 pb-3">
        {!filtered.length && (
          <div className="ui-empty mx-1 text-(length:--text-ui)">
            <MessagesSquare aria-hidden="true" className="size-5" />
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
      <PluginSlot name="footer" builtinActions={FooterActions} />
    </section>
  );
}

function ChatList({ state, dispatch }: PluginContext) {
  const { selected, select, newChat } = useWorkbench();
  const service = useChatService();
  const agents = useMemo(
    () =>
      new Map(
        Object.keys(state.nodes).map((id) => [
          id,
          new Map(service?.agents(state, id).map((agent) => [agent.id, agent])),
        ]),
      ),
    [service, state],
  );
  const unread = useMemo(() => {
    const keys = new Set<string>();
    if (state.catalog.get(notifications)?.status === "enabled") {
      for (const { nodeId, value } of state.plugins.get(notifications) ?? []) {
        for (const { chatId } of notices(value)) {
          if (chatId) keys.add(JSON.stringify([nodeId, chatId]));
        }
      }
    }
    return keys;
  }, [state]);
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
      agents={agents}
      unread={unread}
      turnFor={({ nodeId, item }) => service?.turn(state, nodeId, item.id)}
    />
  );
}

function ChatSettings() {
  const { t } = useTranslation("chat-list");
  const askId = useId();
  const ask = useDeleteConfirmation();
  return (
    <div className="ui-group">
      <Label
        htmlFor={askId}
        className="ui-row cursor-pointer flex-nowrap leading-5"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Trash2
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          {t("confirmDelete")}
        </span>
        <Switch id={askId} checked={ask} onCheckedChange={confirmation.set} />
      </Label>
    </div>
  );
}

export default {
  id: "chat-list",
  slot: "primarySidebar",
  optional: true,
  Component: ChatList,
  settings: [
    {
      id: "chats",
      order: 4,
      title: { ru: ru.chats, en: en.chats },
      icon: <MessagesSquare aria-hidden="true" />,
      Component: ChatSettings,
    },
  ],
} satisfies Plugin;
