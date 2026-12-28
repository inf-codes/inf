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
  Archive,
  Bot,
  ChevronDown,
  Folder,
  MessagesSquare,
  Pin,
  Search,
  Trash2,
  WifiOff,
  X,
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
  type RefObject,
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
import { type DeviceDisplay, useComputers } from "../devices/display";
import { projects } from "../projects/model";
import {
  notices,
  pluginId as notifications,
} from "../push-notifications/model";
import {
  useChatNavigation,
  type Navigation as WorkbenchNavigation,
} from "../workbench/context";
import { Branches, useBranch, useBranchSearch } from "../worktrees/badges";
import { ChatActions } from "./actions";
import { confirmation, useDeleteConfirmation } from "./confirmation";
import {
  groupChats,
  type ProjectIndex,
  type ProjectRow,
  pinned,
  projectChoices,
  projectIndex,
  projectKey,
  searchChats,
  shortComputer,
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
  project,
  group,
  select,
  active,
  unread,
  status,
  statusLabel,
  queued,
  Device,
  sharedName,
  label,
  fullName,
  showComputer,
  lastAgent,
  time,
}: {
  row: ChatRow;
  canPin: boolean;
  project?: string;
  group?: string;
  select: Navigation["select"];
  active: boolean;
  unread?: boolean;
  status?: Exclude<Turn["status"], "completed" | "queued">;
  statusLabel?: string;
  queued: boolean;
  Device: typeof Folder;
  sharedName: string;
  label: string;
  fullName: string;
  showComputer: boolean;
  lastAgent?: string;
  time: Intl.DateTimeFormat;
}) {
  const { t } = useTranslation("chat-list");
  const { nodeId, item, online } = row;
  const tree = useBranch(nodeId, item.projectId);
  const caption = (tree.known ? group : project) ?? t("noProject");
  const fallback = !tree.known && project && project !== group;
  const showLocation = item.pinned || fallback;
  const device =
    !online || (!group && showComputer) || (showLocation && showComputer);
  // On a dedicated line, keep the shared name and truncate it before the ID.
  const prefix = !showLocation && online && !queued && sharedName;
  const updated = time.format(item.updatedAt);
  return (
    <ChatActions
      row={row}
      canPin={canPin}
      lastAgent={lastAgent}
      location={`${project ?? t("noProject")} · ${fullName}`}
      updated={updated}
      worktree={tree.full}
    >
      <Button
        ref={tree.button}
        type="button"
        aria-description={`${caption} · ${fullName} · ${updated}`}
        aria-keyshortcuts="Shift+F10 ContextMenu"
        variant="ghost"
        aria-current={active ? "true" : undefined}
        className={cn(
          "relative isolate h-auto min-h-11 w-full flex-col items-stretch gap-0.5 border-0 px-2 py-2 text-start font-medium whitespace-normal md:pointer-fine:min-h-9 md:pointer-fine:py-[7px]",
          !active && "hover:bg-accent/65",
        )}
        onClick={() => select({ nodeId, id: item.id })}
      >
        {active && <Selection group="current-chat" />}
        <span className="flex min-w-0 items-center gap-1.5 pe-9 text-[0.9375rem] leading-5 md:pointer-fine:pe-7 md:pointer-fine:text-sm md:pointer-fine:leading-[18px]">
          {unread && (
            <>
              <StatusDot active className="text-primary" />
              <span className="sr-only">{t("unread")}</span>
            </>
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
          {lastAgent && <LastAgent label={lastAgent} />}
        </span>
        {(showLocation || device || queued || !tree.line) && (
          <span className="flex min-w-0 items-center gap-1.5 text-[0.8125rem] leading-4 font-normal text-muted-foreground md:pointer-fine:text-xs">
            {showLocation && (
              <>
                <Folder className="size-3.5" aria-hidden="true" />
                <span dir="auto" className="truncate" title={caption}>
                  {caption}
                </span>
              </>
            )}
            {device && (
              <>
                <Device className="size-3.5" aria-hidden="true" />
                <span className="flex min-w-0" title={fullName}>
                  {prefix && <bdi className="truncate">{prefix}</bdi>}
                  <bdi
                    className={cn(
                      "truncate",
                      prefix && "max-w-[65%] shrink-0 whitespace-pre",
                    )}
                  >
                    {prefix && " · "}
                    {label}
                  </bdi>
                </span>
              </>
            )}
            {!online ? (
              <span className="shrink-0">{t("offline")}</span>
            ) : queued ? (
              <span className="truncate">{t("queued")}</span>
            ) : !tree.line && !showLocation && !device ? (
              <time
                className="truncate tabular-nums"
                dateTime={new Date(item.updatedAt).toISOString()}
              >
                {updated}
              </time>
            ) : null}
          </span>
        )}
        {/* A pin already has a project line. Reserve its Git line while
            loading so a click on the next heading can't land on the pin. */}
        {tree.line ??
          (item.pinned && tree.pending && (
            <span className="h-4" aria-hidden="true" />
          ))}
      </Button>
    </ChatActions>
  );
});

function GroupHeading({
  group,
  project,
  computer,
  collapsed,
  toggle,
}: {
  group: string;
  project?: string;
  computer?: DeviceDisplay;
  collapsed: boolean;
  toggle: () => void;
}) {
  const { t } = useTranslation("chat-list");
  const style =
    "flex min-h-9 w-full items-center gap-1.5 px-2 text-[0.8125rem] font-normal text-foreground/75 md:pointer-fine:min-h-8 md:pointer-fine:text-xs";
  if (group === pinned) {
    return (
      <h3 className={style}>
        <Pin className="size-[15px]" aria-hidden="true" />
        {t("pinned")}
      </h3>
    );
  }
  const Icon = project ? Folder : MessagesSquare;
  const title = project ?? t("noProject");
  return (
    <Button
      type="button"
      variant="ghost"
      aria-expanded={!collapsed}
      aria-label={computer && `${title} · ${computer.label}`}
      className={cn(
        style,
        "h-auto justify-start border-0 py-1 text-start aria-expanded:bg-transparent aria-expanded:text-foreground/75 aria-expanded:hover:bg-foreground/[0.065]",
      )}
      onClick={toggle}
    >
      <Icon className="size-[15px]" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate" dir="auto" title={title}>
        {title}
      </span>
      {computer && (
        <span
          className="max-w-[42%] truncate"
          dir="auto"
          title={computer.fullName}
        >
          {shortComputer(computer)}
        </span>
      )}
      <ChevronDown
        aria-hidden="true"
        className={cn(
          "size-3.5 motion-safe:transition-transform ease-ui",
          collapsed && "-rotate-90",
        )}
      />
    </Button>
  );
}

function ChatGroups({
  position,
  sections,
  index,
  savedFolds,
  setFolds,
  showComputer,
  selected,
  select,
  turnFor,
  agents,
  unread,
  pinOwners,
  agentFolds,
}: GroupNavigation & {
  position?: ReadingPosition;
  sections: ReturnType<typeof groupChats>;
  index: ProjectIndex;
  savedFolds: ReadonlySet<string>;
  setFolds: (groups: Set<string>) => void;
  showComputer: boolean;
}) {
  const { t, i18n } = useTranslation("chat-list");
  const { t: renderer } = useTranslation("chat-renderer");
  const computer = useComputers();
  const [searchFolds, setSearchFolds] = useState(() => new Set<string>());
  const folded = position ? savedFolds : searchFolds;
  const updateFolds = position ? setFolds : setSearchFolds;
  function toggle(group: string) {
    const next = new Set(folded);
    if (next.has(group)) next.delete(group);
    else next.add(group);
    updateFolds(next);
  }

  // An unpin can arrive from another device. Reveal only the destination
  // in this view, without changing saved folds while searching.
  const lastPins = useRef(new Set<string>());
  useLayoutEffect(() => {
    const previous = lastPins.current;
    const pins = sections[0]?.[0] === pinned ? sections[0][1] : [];
    lastPins.current = new Set(pins.map((row) => row.key));
    if (!folded.size || !previous.size) return;
    const next = new Set(folded);
    for (const [group, rows] of sections) {
      if (next.has(group) && rows.some((row) => previous.has(row.key)))
        next.delete(group);
    }
    if (next.size !== folded.size) updateFolds(next);
  }, [sections, folded, updateFolds]);
  const viewport = useRef<HTMLDivElement>(null);
  const time = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    [i18n.language],
  );
  // A project per chat must be as cheap to render as one large project.
  // Headings and chats share the same virtual window and reading anchor.
  const { keys, entries } = useMemo(() => {
    const keys: string[] = [];
    const entries: { group: string; row?: ChatRow }[] = [];
    for (const [group, rows] of sections) {
      keys.push(keys.length ? `group:${group}` : "top");
      entries.push({ group });
      if (folded.has(group)) continue;
      for (const row of rows) {
        keys.push(row.key);
        entries.push({ group, row });
      }
    }
    return { keys, entries };
  }, [sections, folded]);
  const latest = useRef(select);
  useLayoutEffect(() => {
    latest.current = select;
  }, [select]);
  const choose = useCallback<Navigation["select"]>(
    (row) => latest.current(row),
    [],
  );
  const window = useVirtualRows({ keys, viewport, estimate: 52, position });
  const slice = window.slice();

  return (
    <div
      ref={viewport}
      data-chat-viewport=""
      className="min-h-12 flex-1 overflow-y-auto overscroll-contain px-2 pb-1 [overflow-anchor:none]"
    >
      <div ref={window.root}>
        <ul className="flow-root" style={{ paddingBottom: slice.after }}>
          {slice.rows.map(({ index: at, before }) => {
            const { group, row } = entries[at];
            const root = index.projects.get(group);
            const props = {
              ref: window.measure,
              "data-virtual-row": at,
              style: { marginTop: before },
              "aria-posinset": at + 1,
              "aria-setsize": entries.length,
            };
            if (!row) {
              return (
                <li
                  key={`group:${group}`}
                  {...props}
                  className={cn("pb-0.5", at > 0 && "pt-1.5")}
                >
                  <GroupHeading
                    group={group}
                    project={root?.label}
                    computer={
                      root && showComputer ? computer(root.nodeId) : undefined
                    }
                    collapsed={folded.has(group)}
                    toggle={() => toggle(group)}
                  />
                </li>
              );
            }
            const { nodeId, item, key, online } = row;
            const binding = projectKey(row);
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
              ? renderer(
                  turn?.question ? "status.question" : `status.${status}`,
                )
              : undefined;
            const current =
              selected?.nodeId === nodeId && selected.id === item.id;
            const machine = computer(nodeId);
            return (
              <li key={key} {...props} className="relative min-w-0 pb-0.5">
                <AgentIcon value={agent?.icon}>
                  <ChatButton
                    row={row}
                    canPin={pinOwners?.has(nodeId) ?? false}
                    project={index.projects.get(binding)?.label}
                    group={index.groups.get(binding)?.label}
                    select={choose}
                    active={current && !selected.subagent}
                    unread={unread?.has(key)}
                    status={status}
                    statusLabel={statusLabel}
                    queued={turn?.status === "queued"}
                    Device={online ? machine.Icon : WifiOff}
                    sharedName={
                      machine.label !== machine.name ? machine.name : ""
                    }
                    label={shortComputer(machine)}
                    fullName={machine.fullName}
                    showComputer={showComputer}
                    lastAgent={lastAgent}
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
                    select={choose}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

interface ListReading {
  main: ReadingPosition;
  archive: ReadingPosition;
}

interface ListPosition extends ListReading {
  agentFolds: Map<string, string>;
  folded: Set<string>;
  filtered?: ListReading & Pick<typeof emptyFilters, "device" | "project">;
}

// The drawer unmounts between visits, and a bridge can serve several groups.
// Keep only committed positions, folds and filter IDs. Never retain search
// terms, open menus or draft titles.
const listPositions = new WeakMap<
  PluginContext["dispatch"],
  Map<string, ListPosition>
>();

export function Sidebar({
  list,
  panel,
  nodes,
  projects: allProjects = [],
  newChat,
  dispatch,
  scope = "",
  ...navigation
}: Navigation & {
  list: ChatRow[];
  panel: RefObject<HTMLElement | null>;
  nodes: string[];
  projects?: ProjectRow[];
  dispatch?: PluginContext["dispatch"];
  scope?: string;
}) {
  const { t } = useTranslation("chat-list");
  const computer = useComputers();
  const archive = useRef<HTMLButtonElement>(null);
  const focused = useRef<{ button: HTMLElement; top: number }>(null);
  const positions = useMemo<ListPosition>(
    () =>
      (dispatch && listPositions.get(dispatch)?.get(scope)) ?? {
        main: {},
        archive: {},
        agentFolds: new Map(),
        folded: new Set(),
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
  const [filters, setFilters] = useState(() => ({
    device: positions.filtered?.device ?? "",
    project: positions.filtered?.project ?? "",
    query: "",
  }));
  const [folded, setFolded] = useState(positions.folded);
  const { query, device, project } = filters;
  const [archived, setArchived] = useState(false);
  const target = nodes.includes(device) ? device : "";
  const choices = useMemo(() => projectChoices(allProjects, ""), [allProjects]);
  const available = useMemo(
    () => (target ? choices.filter((row) => row.nodeId === target) : choices),
    [choices, target],
  );
  const index = useMemo(() => projectIndex(choices), [choices]);
  const option = index.projects.get(project);
  const chosen = !target || option?.nodeId === target ? option : undefined;
  const projectFilter =
    chosen?.key ?? (project === unassigned ? unassigned : "");
  const filtered = useMemo(
    () =>
      searchChats(list, "", target, {
        archived,
        project: projectFilter,
        names: index.names,
      }),
    [list, target, archived, projectFilter, index],
  );
  const match = query.trim();
  const search = useBranchSearch(panel, match ? filtered : []);
  const sections = useMemo(() => {
    const rows = match
      ? searchChats(filtered, match, "", {
          archived,
          names: index.names,
          branches: search?.names,
          computerName: (id) => computer(id).label,
        })
      : filtered;
    return groupChats(rows, index);
  }, [filtered, match, archived, index, search?.names, computer]);
  const archiveCount = useMemo(
    () => list.reduce((count, row) => count + Number(!!row.item.archived), 0),
    [list],
  );

  // A mutation can move the trigger beyond the virtual window or remove
  // the last row. Keep keyboard focus nearby without scrolling to a pin.
  useLayoutEffect(() => {
    const last = focused.current;
    if (!last || last.button.isConnected) return;
    focused.current = null;
    requestAnimationFrame(() => {
      if (!panel.current || document.activeElement !== document.body) return;
      const box = panel.current.querySelector("[data-chat-viewport]");
      const bounds = box?.getBoundingClientRect();
      let next = archive.current;
      let distance = Infinity;
      if (box && bounds) {
        for (const button of box.querySelectorAll<HTMLButtonElement>(
          "button[aria-keyshortcuts]",
        )) {
          const { top, bottom } = button.getBoundingClientRect();
          if (top < bounds.top || bottom > bounds.bottom) continue;
          if (Math.abs(top - last.top) < distance) {
            distance = Math.abs(top - last.top);
            next = button;
          }
        }
      }
      next?.focus({ preventScroll: true });
    });
  }, [sections]);

  // Keep the unfiltered lists and just the current device/project pair.
  // Search results always have their own transient scroll position.
  const selection = useMemo(() => {
    if (!device && !project) return;
    const saved = positions.filtered;
    return saved?.device === device && saved.project === project
      ? saved
      : { device, project, main: {}, archive: {} };
  }, [positions, device, project]);
  const reading =
    selection && (target || projectFilter) ? selection : positions;
  useLayoutEffect(() => {
    positions.folded = folded;
    positions.filtered = selection;
  }, [positions, folded, selection]);

  const hasFilters = !!(match || target || projectFilter);
  const position = archived ? reading.archive : reading.main;

  return (
    <section
      ref={panel}
      onFocusCapture={({ target, currentTarget }) => {
        if (!currentTarget.contains(target)) return;
        focused.current = target.closest("[data-virtual-row]")
          ? { button: target, top: target.getBoundingClientRect().top }
          : null;
      }}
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
        newChat={() => {
          setArchived(false);
          setFilters({ device: target, project: projectFilter, query: "" });
          if (newChat)
            newChat(chosen?.nodeId ?? (target || undefined), chosen?.item.id);
          else navigation.select(null);
        }}
      />
      {!sections.length ? (
        <div className="min-h-12 flex-1 overflow-y-auto overscroll-contain px-4">
          <div className="flex min-h-full flex-col items-center justify-center gap-2.5 py-5 pb-10 text-center text-[0.8125rem] text-muted-foreground [overflow-wrap:anywhere]">
            {match ? (
              <Search aria-hidden="true" className="size-6" />
            ) : (
              <Folder aria-hidden="true" className="size-7 opacity-80" />
            )}
            <p role="status">
              {t(
                search?.pending
                  ? "searching"
                  : match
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
            {hasFilters && !search?.pending && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-10 text-xs text-foreground md:pointer-fine:h-8"
                onClick={() => setFilters(emptyFilters)}
              >
                {t("clear")}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <ChatGroups
          key={JSON.stringify([archived, match, target, projectFilter])}
          agentFolds={positions.agentFolds}
          position={match ? undefined : position}
          sections={sections}
          index={index}
          showComputer={!target && nodes.length > 1}
          savedFolds={folded}
          setFolds={setFolded}
          {...navigation}
        />
      )}
      <div className="shrink-0 px-2 py-2">
        <Button
          ref={archive}
          type="button"
          variant="ghost"
          aria-label={t("archiveTab")}
          aria-pressed={archived}
          title={t(archived ? "exitArchive" : "archiveTab")}
          className="h-10 w-full justify-start gap-2 border-0 px-2 text-[0.8125rem] font-normal text-foreground/75 aria-pressed:bg-accent aria-pressed:text-foreground md:pointer-fine:h-9"
          onClick={() => setArchived(!archived)}
        >
          <Archive aria-hidden="true" className="size-4" />
          {t("archiveTab")}
          {archived ? (
            <X className="ms-auto size-4" aria-hidden="true" />
          ) : archiveCount > 0 ? (
            <span className="ms-auto text-xs text-muted-foreground tabular-nums">
              {archiveCount}
            </span>
          ) : null}
        </Button>
      </div>
      <PluginSlot name="footer" builtinActions={FooterActions} />
    </section>
  );
}

function ChatList({ state, dispatch }: PluginContext) {
  const { selected, select, newChat } = useChatNavigation();
  const panel = useRef<HTMLElement>(null);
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
    <Branches context={{ state, dispatch }} panel={panel}>
      <Sidebar
        key={scope}
        panel={panel}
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
    <div className="ui-group @container">
      <Label
        htmlFor={askId}
        className="ui-row cursor-pointer flex-nowrap py-1.5 leading-5 @max-[14rem]:flex-col @max-[14rem]:items-start"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Trash2
            className="size-4 shrink-0 text-muted-foreground @max-[14rem]:hidden"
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
