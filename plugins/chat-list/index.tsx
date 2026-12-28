import { useTranslation } from "@inf.codes/i18n";
import {
  isObject,
  type Plugin,
  type PluginContext,
  PluginSlot,
  useChatService,
} from "@inf.codes/plugin-sdk";
import type { AgentInfo, Turn } from "@inf.codes/plugin-sdk/chat";
import { Button } from "@inf.codes/ui/components/button";
import {
  Bot,
  ChevronDown,
  Folder,
  MessagesSquare,
  Pin,
  Trash2,
  WifiOff,
} from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { Selection } from "@inf.codes/ui/components/selection";
import { StatusDot } from "@inf.codes/ui/components/status-dot";
import { Switch } from "@inf.codes/ui/components/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import {
  type ReadingPosition,
  useVirtualRows,
} from "@inf.codes/ui/hooks/use-virtual-rows";
import { cn } from "@inf.codes/ui/lib/utils";
import {
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AgentMark } from "../chat-renderer/agent-status";
import { chatIdentity } from "../chat-renderer/disclosure";
import { type ChatRow, chats } from "../chats/model";
import { useComputers } from "../devices/display";
import { projects } from "../projects/model";
import {
  notices,
  pluginId as notifications,
} from "../push-notifications/model";
import {
  useChatNavigation,
  type Navigation as WorkbenchNavigation,
} from "../workbench/context";
import { Branches, useBranch } from "../worktrees/badges";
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
import { ChatListHeader, emptyFilters } from "./header";
import { SubagentRows } from "./subagents";

export { chats, searchChats };

type Navigation = Pick<
  WorkbenchNavigation,
  "selected" | "select" | "newChat"
> & {
  turnFor?: (row: ChatRow) => Turn | undefined;
  agents?: ReadonlyMap<string, ReadonlyMap<string, AgentInfo>>;
  unread?: ReadonlySet<string>;
  pinOwners?: ReadonlySet<string>;
};

type GroupNavigation = Navigation & { agentFolds: Map<string, string> };

const AgentIcon = createContext<ReactNode>(undefined);
type ProjectCaption = { name: string; source?: string };

function supportsPin(node: PluginContext["state"]["nodes"][string]) {
  const catalog = node.snapshot?.plugins.plugins;
  const entry = isObject(catalog) ? catalog.chats : null;
  const manifest = isObject(entry) ? entry.manifest : null;
  return (
    isObject(manifest) &&
    Array.isArray(manifest.methods) &&
    manifest.methods.includes("pin")
  );
}

function LastAgent({ label }: { label: string }) {
  const icon = useContext(AgentIcon);
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span role="img" aria-label={label} />}
        className="inline-flex size-3.5 shrink-0 items-center justify-center [&_svg]:size-3.5"
      >
        {icon ?? <Bot aria-hidden="true" />}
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

const ChatButton = memo(function ChatButton({
  row,
  canPin,
  project: caption,
  select,
  active,
  unread,
  status,
  statusLabel,
  queued,
  Device,
  label,
  fullName,
  lastAgent,
  branches,
  time,
}: {
  row: ChatRow;
  canPin: boolean;
  project?: ProjectCaption;
  select: Navigation["select"];
  active: boolean;
  unread?: boolean;
  status?: Exclude<Turn["status"], "completed" | "queued">;
  statusLabel?: string;
  queued: boolean;
  Device: typeof Folder;
  label: string;
  fullName: string;
  lastAgent?: string;
  branches: boolean;
  time: Intl.DateTimeFormat;
}) {
  const { t } = useTranslation("chat-list");
  const { nodeId, item, online } = row;
  const tree = useBranch(
    nodeId,
    item.projectId,
    caption?.source ?? caption?.name,
  );
  const project = (tree.known && caption?.source) || caption?.name;
  return (
    <ChatActions
      row={row}
      canPin={canPin}
      lastAgent={lastAgent}
      worktree={tree.full}
    >
      <Button
        ref={tree.button}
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
          {unread && (
            <>
              <StatusDot active className="text-primary" />
              <span className="sr-only">{t("unread")}</span>
            </>
          )}
          {item.pinned && (
            <Pin
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          )}
          <span dir="auto" className="truncate" title={item.title}>
            {item.title}
          </span>
          {status && (
            <span
              className="shrink-0 text-muted-foreground"
              role="img"
              aria-label={statusLabel}
              title={statusLabel}
            >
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
            branches && "mr-14",
          )}
        >
          <Device className="size-3" aria-hidden="true" />
          <span className="@container/device flex min-w-0 flex-1 items-center gap-1.5">
            {project && (
              <>
                <span
                  className="max-w-1/2 truncate @max-[5rem]/device:sr-only"
                  title={caption?.name}
                >
                  {project}
                </span>
                <span aria-hidden="true" className="@max-[5rem]/device:hidden">
                  ·
                </span>
              </>
            )}
            <span className="truncate" title={fullName}>
              {label}
            </span>
          </span>
          {online && queued && <span className="shrink-0">{t("queued")}</span>}
          {!online && (
            <span className="shrink-0 @max-[11rem]/metadata:sr-only">
              {t("offline")}
            </span>
          )}
          {lastAgent && <LastAgent label={lastAgent} />}
          <time
            className="shrink-0 tabular-nums"
            dateTime={new Date(item.updatedAt).toISOString()}
          >
            {time.format(item.updatedAt)}
          </time>
        </span>
        {tree.line}
      </Button>
    </ChatActions>
  );
});

function Group({
  start,
  window,
  collapsed,
  toggle,
  group,
  rows,
  names,
  selected,
  select,
  turnFor,
  agents,
  unread,
  pinOwners,
  agentFolds,
}: GroupNavigation & {
  group: "pinned" | "today" | "earlier";
  start: number;
  window: ReturnType<typeof useVirtualRows>;
  collapsed: boolean;
  toggle: () => void;
  rows: ChatRow[];
  names: ReadonlyMap<string, ProjectCaption>;
}) {
  const { t, i18n } = useTranslation("chat-list");
  const { t: renderer } = useTranslation("chat-renderer");
  const computer = useComputers();
  const listId = useId();
  const time = useMemo(
    () =>
      new Intl.DateTimeFormat(
        i18n.language,
        group === "today"
          ? { timeStyle: "short" }
          : { month: "short", day: "numeric" },
      ),
    [i18n.language, group],
  );
  if (!rows.length) return null;
  const first = start + 1;
  const slice = window.slice(first, first + (collapsed ? 0 : rows.length));

  return (
    <div>
      <div
        ref={window.measure}
        data-virtual-row={start}
        className={start ? "pt-4" : undefined}
      >
        <Button
          variant="ghost"
          aria-expanded={!collapsed}
          aria-controls={listId}
          className="h-8 w-full gap-2 rounded-md px-2.5 text-xs font-semibold text-muted-foreground aria-expanded:bg-transparent"
          onClick={toggle}
        >
          {t(group)}
          <span
            aria-hidden="true"
            className="mr-auto text-xs font-normal tabular-nums"
          >
            {rows.length}
          </span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-3.5 motion-safe:transition-transform ease-ui",
              collapsed && "-rotate-90",
            )}
          />
        </Button>
      </div>
      <ul
        id={listId}
        hidden={collapsed}
        className="ui-reveal flow-root"
        style={{ paddingBottom: slice.after }}
      >
        {slice.rows.map(({ index, before }) => {
          const row = rows[index - first];
          const { nodeId, item, key, online } = row;
          const project = names.get(projectKey(row));
          const turn = turnFor?.(row);
          const provider = turn?.lastRunProvider;
          const agent = provider
            ? agents?.get(nodeId)?.get(provider)
            : undefined;
          const lastAgent = provider
            ? t("lastAgent", { name: agent?.name.trim() || provider })
            : undefined;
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
          const current =
            selected?.nodeId === nodeId && selected.id === item.id;
          const machine = computer(nodeId);
          const Device = online ? (project ? Folder : machine.Icon) : WifiOff;
          return (
            <li
              key={key}
              ref={window.measure}
              data-virtual-row={index}
              style={{ marginTop: before }}
              aria-posinset={index - first + 1}
              aria-setsize={rows.length}
              className={cn(
                "relative min-w-0",
                index < first + rows.length - 1 && "pb-0.5",
              )}
            >
              <AgentIcon value={agent?.icon}>
                <ChatButton
                  row={row}
                  canPin={pinOwners?.has(nodeId) ?? false}
                  project={project}
                  select={select}
                  active={current && !selected.subagent}
                  unread={unread?.has(key)}
                  status={status}
                  statusLabel={statusLabel}
                  queued={turn?.status === "queued"}
                  Device={Device}
                  label={machine.label}
                  fullName={machine.fullName}
                  lastAgent={lastAgent}
                  branches={!!turn?.subagents?.length}
                  time={time}
                />
              </AgentIcon>
              {!!turn?.subagents?.length && (
                <SubagentRows
                  key={turn.id}
                  folds={agentFolds}
                  row={row}
                  turnId={turn.id}
                  agents={turn.subagents}
                  selectedId={
                    current && selected.subagent?.turnId === turn.id
                      ? selected.subagent.id
                      : undefined
                  }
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

function ChatGroups({
  position,
  pinned,
  today,
  earlier,
  names,
  select,
  ...navigation
}: GroupNavigation & {
  position?: ReadingPosition;
  pinned: ChatRow[];
  today: ChatRow[];
  earlier: ChatRow[];
  names: ReadonlyMap<string, ProjectCaption>;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState({
    pinned: false,
    today: false,
    earlier: false,
  });
  const { keys, sections } = useMemo(() => {
    const keys: string[] = [];
    const groups = { pinned, today, earlier };
    const sections = (["pinned", "today", "earlier"] as const).map((group) => {
      const start = keys.length;
      const rows = groups[group];
      if (rows.length) {
        // The first heading stays at the top when the first pin appears.
        // Scrolled views keep their existing node/chat anchor.
        keys.push(start ? group : "top");
        if (!folded[group]) for (const row of rows) keys.push(row.key);
      }
      return { group, rows, start };
    });
    return { keys, sections };
  }, [pinned, today, earlier, folded]);
  const latest = useRef(select);
  useLayoutEffect(() => {
    latest.current = select;
  }, [select]);
  const choose = useCallback<Navigation["select"]>(
    (row) => latest.current(row),
    [],
  );
  const window = useVirtualRows({ keys, viewport, estimate: 56, position });

  return (
    <div
      ref={viewport}
      className="min-h-14 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 [overflow-anchor:none]"
    >
      <div ref={window.root}>
        {sections.map(({ group, rows, start }) => (
          <Group
            key={group}
            group={group}
            rows={rows}
            names={names}
            {...navigation}
            select={choose}
            start={start}
            window={window}
            collapsed={folded[group]}
            toggle={() => setFolded({ ...folded, [group]: !folded[group] })}
          />
        ))}
      </div>
    </div>
  );
}

interface ListPosition {
  main: ReadingPosition;
  archive: ReadingPosition;
  agentFolds: Map<string, string>;
}

// The drawer unmounts between visits, and a bridge can serve several groups.
// Only committed visits update the cache. Never retain menus or draft titles.
const listPositions = new WeakMap<
  PluginContext["dispatch"],
  Map<string, ListPosition>
>();

export function Sidebar({
  list,
  nodes,
  projects: allProjects = [],
  newChat,
  dispatch,
  scope = "",
  ...navigation
}: Navigation & {
  list: ChatRow[];
  nodes: string[];
  projects?: ProjectRow[];
  dispatch?: PluginContext["dispatch"];
  scope?: string;
}) {
  const { t } = useTranslation("chat-list");
  const computer = useComputers();
  const [filters, setFilters] = useState(emptyFilters);
  const { query, device, project } = filters;
  const [archived, setArchived] = useState(false);
  const target = nodes.includes(device) ? device : "";
  const available = useMemo(
    () => projectChoices(allProjects, target),
    [allProjects, target],
  );
  const names = useMemo(
    () => new Map(available.map(({ key, item }) => [key, item.name])),
    [available],
  );
  // Keep the full, distinct names in filters and while the owner is offline.
  // A verified branch row can share its original project's short caption.
  const captions = useMemo(
    () =>
      new Map(
        available.map(({ key, item, nodeId }) => [
          key,
          {
            name: item.name,
            source: item.worktreeOf
              ? names.get(JSON.stringify([nodeId, item.worktreeOf]))
              : undefined,
          },
        ]),
      ),
    [available, names],
  );
  const chosen = available.find(({ key }) => key === project);
  const projectFilter =
    chosen?.key ?? (project === unassigned ? unassigned : "");
  const midnight = new Date().setHours(0, 0, 0, 0);
  const searchNames = query.trim() || projectFilter ? names : undefined;
  const searchDevice = query.trim() ? computer : undefined;
  const { pinned, today, earlier } = useMemo(() => {
    const filtered = searchChats(list, query, target, {
      archived,
      project: projectFilter,
      names: searchNames,
      computerName: searchDevice && ((id) => searchDevice(id).label),
    });
    const pinned: ChatRow[] = [];
    const today: ChatRow[] = [];
    const earlier: ChatRow[] = [];
    for (const row of filtered) {
      if (row.item.pinned) pinned.push(row);
      else (row.item.updatedAt >= midnight ? today : earlier).push(row);
    }
    return { pinned, today, earlier };
  }, [
    list,
    query,
    target,
    archived,
    projectFilter,
    midnight,
    searchNames,
    searchDevice,
  ]);
  const positions = useMemo<ListPosition>(
    () =>
      (dispatch && listPositions.get(dispatch)?.get(scope)) ?? {
        main: {},
        archive: {},
        agentFolds: new Map(),
      },
    [dispatch, scope],
  );
  useLayoutEffect(() => {
    if (!dispatch) return;
    const groups =
      listPositions.get(dispatch) ?? new Map<string, ListPosition>();
    groups.delete(scope);
    groups.set(scope, positions);
    if (groups.size > 6) {
      const oldest = groups.keys().next();
      if (!oldest.done) groups.delete(oldest.value);
    }
    listPositions.set(dispatch, groups);
  }, [dispatch, scope, positions]);
  const hasFilters = !!(query.trim() || target || projectFilter);

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col text-(length:--text-ui)"
      aria-label={t("chats")}
    >
      <ChatListHeader
        nodes={nodes}
        projects={available}
        selected={chosen}
        filters={{ query, device: target, project: projectFilter }}
        onChange={setFilters}
        archived={archived}
        toggleArchive={() => setArchived(!archived)}
        newChat={() => {
          setArchived(false);
          setFilters({ device: target, project: projectFilter, query: "" });
          if (newChat)
            newChat(chosen?.nodeId ?? (target || undefined), chosen?.item.id);
          else navigation.select(null);
        }}
      />
      {!pinned.length && !today.length && !earlier.length ? (
        <div className="min-h-14 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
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
                onClick={() => setFilters(emptyFilters)}
              >
                {t("clear")}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <ChatGroups
          key={JSON.stringify([archived, query, target, projectFilter])}
          agentFolds={positions.agentFolds}
          position={
            hasFilters
              ? undefined
              : archived
                ? positions.archive
                : positions.main
          }
          pinned={pinned}
          today={today}
          earlier={earlier}
          names={captions}
          {...navigation}
        />
      )}
      <PluginSlot name="footer" builtinActions={FooterActions} />
    </section>
  );
}

function ChatList({ state, dispatch }: PluginContext) {
  const { selected, select, newChat } = useChatNavigation();
  const service = useChatService();
  // Use the same group as the transcript, including a consensus from peers
  // on phones and legacy computers without a local scope.
  const { scope } = chatIdentity(state, state.local ?? "", undefined);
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
  // A fresh snapshot can carry thousands of unchanged chat summaries. Share
  // only equal rows from this dispatcher, never a call bound to another owner.
  const previous = useRef<{
    dispatch: PluginContext["dispatch"];
    scope: string;
    list: ChatRow[];
  }>(null);
  const list = useMemo(() => {
    const next = chats({ state, dispatch });
    const old = previous.current;
    if (!old || old.dispatch !== dispatch || old.scope !== scope) return next;
    let changed = next.length !== old.list.length;
    let byKey: Map<string, ChatRow> | undefined;
    for (let index = 0; index < next.length; index++) {
      const row = next[index];
      let prior: ChatRow | undefined = old.list[index];
      // Most snapshots have the same ordering. Build the index only if
      // a new message moves a chat past otherwise unchanged rows.
      if (prior?.key !== row.key) {
        changed = true;
        byKey ??= new Map(old.list.map((entry) => [entry.key, entry]));
        prior = byKey.get(row.key);
      }
      if (
        prior &&
        prior.online === row.online &&
        prior.item.title === row.item.title &&
        prior.item.projectId === row.item.projectId &&
        prior.item.archived === row.item.archived &&
        prior.item.pinned === row.item.pinned &&
        prior.item.updatedAt === row.item.updatedAt &&
        prior.item.messageCount === row.item.messageCount
      )
        next[index] = prior;
      else changed = true;
    }
    return changed ? next : old.list;
  }, [state, dispatch, scope]);
  useLayoutEffect(() => {
    previous.current = { dispatch, scope, list };
  }, [dispatch, scope, list]);
  const projectRows = useMemo(
    () => projects({ state, dispatch }),
    [state, dispatch],
  );
  const nodes = Object.keys(state.nodes).sort();
  return (
    <Branches context={{ state, dispatch }}>
      <Sidebar
        key={scope}
        scope={scope}
        list={list}
        nodes={nodes}
        pinOwners={new Set(nodes.filter((id) => supportsPin(state.nodes[id])))}
        projects={projectRows}
        selected={selected}
        select={select}
        newChat={newChat}
        dispatch={dispatch}
        agents={agents}
        unread={unread}
        turnFor={({ nodeId, item }) => service?.turn(state, nodeId, item.id)}
      />
    </Branches>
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
  contributions: { "chats.settings": ChatSettings },
} satisfies Plugin;
