import pulse from "@iconify-icons/ph/pulse";
import { Button } from "@inf.codes/ui/components/button";
import {
  Archive,
  ArrowUpDown,
  Check,
  ChevronDown,
  CircleHelp,
  Clock,
  Folder,
  FolderPlus,
  Folders,
  FunnelX,
  MessagesSquare,
  MonitorSmartphone,
  PencilLine,
  Pin,
  Plus,
  Search,
  X,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { onPreference, savePreference } from "@inf.codes/ui/lib/preferences";
import {
  type Chat,
  chatSelectionSlot,
  errorMessage,
  Icon,
  type Selection,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChildBadge, ProjectLabel, statusLabel } from "./appearance";
import { useWorkspaceBranches } from "./branches";
import { needsYou, type TreeItem, visibleItems } from "./chat-tree";
import { type Grouping, groupChats, type Row, useDirectory } from "./directory";
import { Limits } from "./limits";
import {
  type Action,
  type Change,
  ChatRow,
  confirmDeleteKey,
  EditChat,
} from "./row";
import { SubagentRows } from "./subagents";
import { Subchats, useCreateSubchat } from "./subchats";

const layouts = [
  ["active", "All active chats"],
  ["project", "Group by project"],
  ["recent", "Group by date"],
] as const;
const groupingKey = "inf.chat-list.grouping";
const waitingKey = "inf.chat-list.waiting-first";
const sortOptions = [
  { label: "Recent activity", priority: false },
  { label: "Needs you first", priority: true },
];
function saved(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function layout(value: string | null): Grouping {
  // Keep the denser project list on desktop without changing saved layouts
  // or the activity-first drawer on a phone.
  if (
    value == null &&
    typeof window !== "undefined" &&
    !document.documentElement.hasAttribute("data-mobile-app") &&
    window.innerWidth >= 768
  )
    return "project";
  return value === "project" || value === "recent" ? value : "active";
}

export function ChatList(context: Selection) {
  const { t: tr, locale } = useI18n("ui");
  const { state, selected } = useCore();
  const { sources, projects, rows, invoke } = useDirectory();
  const watchBranch = useWorkspaceBranches();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const update = () => {
      if (!document.hidden) setNow(Date.now());
    };
    const timer = window.setInterval(update, 60000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  const [device, chooseDevice] = useState("");
  const [workspace, chooseWorkspace] = useState("");
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [grouping, group] = useState(() => layout(saved(groupingKey)));
  const [waitingFirst, prioritize] = useState(
    () => saved(waitingKey) === "true",
  );
  const [sorting, setSorting] = useState(false);
  useLayoutEffect(
    () => onPreference(groupingKey, (value) => group(layout(value))),
    [],
  );
  useLayoutEffect(
    () => onPreference(waitingKey, (value) => prioritize(value === "true")),
    [],
  );
  const [search, filter] = useState("");
  const [collapsed, fold] = useState<string[]>([]);
  const [dialog, edit] = useState<Action>();
  const [saving, working] = useState(false);
  const [error, fail] = useState("");
  const { create: subchat, creating } = useCreateSubchat(context, fail);
  const busy = saving || creating;
  const [closed, setClosed] = useState(() => new Set<string>());
  const [searching, setSearching] = useState(false);
  const [filters, setFilters] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  function closeSearch() {
    setSearching(false);
    filter("");
    toggle.current?.focus();
  }
  function clear() {
    chooseDevice("");
    chooseWorkspace("");
    filter("");
  }
  const input = useRef<HTMLInputElement>(null);
  const query = search.trim().toLocaleLowerCase(locale);
  const source = sources.find((item) => item.index.identity.nodeId === device);
  const options = projects.filter((item) => !source || item.source === source);
  const project = options.find((item) => item.key === workspace);
  const matching = rows.filter((row) => {
    if (
      (source && source !== row.source) ||
      (project && project !== row.project)
    )
      return false;
    return (
      !query ||
      [
        row.chat.title,
        row.project?.name,
        row.project?.workspace.path,
        row.source.name,
        row.source.index.identity.nodeId,
        row.source.index.identity.deviceId,
      ].some((value) => value?.toLocaleLowerCase(locale).includes(query))
    );
  });
  const grouped = groupChats(
    matching.filter((row) => !row.chat.archived),
    grouping,
    grouping === "active" && waitingFirst,
  );
  const archived = matching.filter((row) => row.chat.archived);
  // The Archive heading is its own group. Keep pinned chats first and
  // preserve subchat relationships without repeating the active headings.
  const archiveItems = archiveOpen
    ? groupChats(archived, "active").flatMap((section) => section.rows)
    : [];
  // Reveal the new selection, keeping unrelated threads folded.
  useLayoutEffect(() => {
    const inArchive = !!context.chat?.archived;
    if (inArchive) setArchiveOpen(true);
    if (!closed.size && !collapsed.length) return;
    // Search can hide a selected chat's ancestors. Find the path it will
    // occupy after search closes, only when the actual selection changes.
    const sections =
      query || inArchive
        ? groupChats(
            rows.filter((row) => !!row.chat.archived === inArchive),
            inArchive ? "active" : grouping,
          )
        : grouped;
    for (const section of sections) {
      const path: string[] = [];
      for (const item of section.rows) {
        path.length = item.depth;
        if (
          item.row.source.peer === selected &&
          item.row.chat.id === context.chat?.id
        ) {
          if (!inArchive)
            fold((keys) => keys.filter((key) => key !== section.key));
          setClosed((keys) => {
            const next = new Set(keys);
            for (const key of path) next.delete(key);
            return next;
          });
          return;
        }
        path.push(item.key);
      }
    }
  }, [selected, context.chat?.id]);

  function toggleThread(key: string) {
    setClosed((keys) => {
      const next = new Set(keys);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  useEffect(() => {
    function reveal() {
      setSearching(true);
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.select();
      });
    }
    function key(event: KeyboardEvent) {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k" &&
        !event.isComposing &&
        !document.querySelector(
          '[role="dialog"]:not([data-ending-style]), [role="menu"]:not([data-ending-style])',
        )
      ) {
        event.preventDefault();
        context.openSidebar?.();
        reveal();
      }
    }
    window.addEventListener("keydown", key);
    window.addEventListener("inf:search-chats", reveal);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("inf:search-chats", reveal);
    };
  }, [context]);

  function open(row: Row) {
    if (row.source.offline) return;
    context.openChat(row.chat.id, row.source.peer);
  }
  async function create() {
    const target =
      project ??
      options.find(
        (item) =>
          item.workspace.id === context.workspace?.id &&
          item.source.peer === selected,
      ) ??
      options[0];
    if (!target) {
      context.openRepository();
      return;
    }
    if (context.newChat) {
      context.newChat(target.workspace.id, target.source.peer);
    } else {
      working(true);
      fail("");
      try {
        const chat = await invoke<Chat>(
          target.source.peer,
          "inf.projects",
          "chat",
          { workspaceId: target.workspace.id, title: "New chat" },
        );
        context.openChat(chat.id, target.source.peer);
      } catch (reason) {
        fail(errorMessage(reason));
        return;
      } finally {
        working(false);
      }
    }
    closeSearch();
    fold([]);
  }
  const change: Change = async (row, update, skip) => {
    if (busy) return;
    working(true);
    fail("");
    try {
      await invoke(
        row.source.peer,
        "inf.conversation",
        "title" in update ? "rename" : "update",
        {
          chatId: row.chat.id,
          expectedRevision: row.chat.revision,
          ...update,
        },
      );
      // Only a confirmed deletion can change this preference. Cancelling or
      // failing to reach a remote computer must leave it untouched.
      if ("deleted" in update && skip)
        savePreference(confirmDeleteKey, "false");
      edit(undefined);
    } catch (reason) {
      fail(errorMessage(reason));
    } finally {
      working(false);
    }
  };

  const folds = useRef(new Map<string, string>());
  const title = project
    ? source
      ? project.name
      : [project.name, project.source.name].join(" · ")
    : tr("All projects");
  const searchLabel = tr("Search chats");
  const iconButton =
    "size-10 text-muted-foreground md:pointer-fine:size-[34px]";
  useEffect(() => {
    if (searching) input.current?.focus();
  }, [searching]);
  if (!state) return null;

  function renderRows(items: TreeItem[], showLocation: boolean) {
    return (
      <div className="grid min-w-0 grid-cols-1">
        {(query ? items : visibleItems(items, closed)).map(
          ({ row, key, depth, guides, childCount, childState }) => (
            <div
              key={key}
              data-chat-depth={depth}
              data-chat-layout={grouping}
              style={
                depth ? { marginInlineStart: guides.length * 16 } : undefined
              }
              className="relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto_auto] data-[chat-depth=0]:my-1"
            >
              {guides.map((continues, index) => {
                const level = guides.length - index;
                if (!continues && level > 1) return null;
                return (
                  <span
                    key={level}
                    aria-hidden="true"
                    data-chat-guide={continues ? "line" : "end"}
                    style={{ insetInlineStart: 8 - level * 16 }}
                  />
                );
              })}
              <ChatRow
                row={row}
                now={now}
                watchBranch={watchBranch}
                showComputer={!source && sources.length > 1}
                compact={depth > 0}
                condensed={grouping === "project" && !showLocation && !depth}
                withBadges={
                  (childCount > 0 && !query) || !!row.turn?.subagents?.length
                }
                showLocation={showLocation}
                dialogOpen={!!dialog}
                current={
                  row.source.peer === selected &&
                  context.chat?.id === row.chat.id
                }
                local={row.source.peer === selected}
                busy={busy}
                open={() => open(row)}
                subchat={() =>
                  void subchat(
                    row.chat,
                    row.source.peer,
                    row.source.index.identity,
                    (params) =>
                      invoke<Chat>(
                        row.source.peer,
                        "inf.conversation",
                        "subchat",
                        params,
                      ),
                    () => {
                      if (searching) closeSearch();
                    },
                  )
                }
                edit={(action) => {
                  fail("");
                  edit(action);
                }}
                change={change}
              />
              {childCount > 0 && !query && (
                <ChildBadge
                  label={tr("Subchats of {name}", { name: row.chat.title })}
                  count={childCount}
                  state={childState}
                  expanded={!closed.has(key)}
                  provider={row.turn?.providerId}
                  toggle={() => toggleThread(key)}
                />
              )}
              <SubagentRows
                key={row.turn?.id}
                row={row}
                openChat={context.openChat}
                folds={folds.current}
              />
            </div>
          ),
        )}
      </div>
    );
  }

  return (
    <nav
      data-chat-directory=""
      aria-label={tr("Projects and chats")}
      className="flex min-h-0 min-w-0 flex-1 flex-col text-(length:--text-ui)"
    >
      <header className="flex min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain [@media(min-height:440px)]:shrink-0">
        <div
          data-directory-toolbar=""
          className="flex shrink-0 items-center gap-1"
        >
          <Popover open={filters} onOpenChange={setFilters}>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  className="h-10 min-w-0 shrink justify-start gap-1 border-0 text-sm font-semibold"
                  aria-label={[title, tr("Chat filters")].join(", ")}
                  title={title}
                />
              }
            >
              <span className="truncate" dir="auto">
                {title}
              </span>
              <ChevronDown className="size-3.5 text-muted-foreground" />
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="max-h-(--available-height) w-[min(18rem,calc(100vw-1rem),var(--available-width))] gap-1 overflow-y-auto overscroll-contain p-2"
            >
              <div className="flex shrink-0 items-center justify-between ps-2">
                <PopoverTitle>{tr("Chat filters")}</PopoverTitle>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={iconButton}
                  aria-label={tr("Close filters")}
                  onClick={() => setFilters(false)}
                >
                  <X />
                </Button>
              </div>
              <SelectField
                aria-label={tr("Filter by device")}
                className="h-11 w-full shrink-0 md:pointer-fine:h-9"
                variant="ghost"
                value={source?.index.identity.nodeId ?? ""}
                onValueChange={(value) => {
                  chooseDevice(value);
                  chooseWorkspace("");
                }}
                items={[
                  {
                    value: "",
                    label: tr("All devices"),
                    icon: <MonitorSmartphone />,
                  },
                  ...sources.map((item) => ({
                    value: item.index.identity.nodeId,
                    label: item.name,
                    icon: <MonitorSmartphone />,
                  })),
                ]}
              />
              <SelectField
                aria-label={tr("Filter by project")}
                className="h-11 w-full shrink-0 md:pointer-fine:h-9"
                variant="ghost"
                value={project?.key ?? ""}
                onValueChange={chooseWorkspace}
                items={[
                  { value: "", label: tr("All projects"), icon: <Folders /> },
                  ...options.map((item) => ({
                    value: item.key,
                    label:
                      sources.length > 1
                        ? [item.name, item.source.name].join(" · ")
                        : item.name,
                    icon: <Folder />,
                  })),
                ]}
              />
              <div className="my-1 border-y border-border py-1">
                {layouts.map(([value, name]) => (
                  <Button
                    key={value}
                    type="button"
                    variant="ghost"
                    className="h-10 w-full justify-start text-muted-foreground aria-pressed:text-foreground md:pointer-fine:h-9"
                    aria-pressed={grouping === value}
                    onClick={() => {
                      savePreference(groupingKey, value);
                      setFilters(false);
                    }}
                  >
                    {value === "project" ? (
                      <Folders />
                    ) : value === "recent" ? (
                      <Clock />
                    ) : (
                      <MessagesSquare />
                    )}
                    {tr(name)}
                    {grouping === value && <Check className="ms-auto" />}
                  </Button>
                ))}
              </div>
              <Button
                type="button"
                variant="ghost"
                className="h-10 justify-start text-muted-foreground md:pointer-fine:h-9"
                onClick={() => {
                  setFilters(false);
                  context.openRepository();
                }}
              >
                <FolderPlus />
                {tr("Open repository")}
              </Button>
              {(project || source || query) && (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-10 justify-start text-muted-foreground md:pointer-fine:h-9"
                  onClick={() => {
                    clear();
                    setFilters(false);
                  }}
                >
                  <FunnelX />
                  {tr("Clear filters")}
                </Button>
              )}
            </PopoverContent>
          </Popover>
          {project && (
            <Button
              variant="ghost"
              size="icon"
              className="size-9 text-muted-foreground md:pointer-fine:size-7"
              aria-label={tr("Remove project filter for {name}", {
                name: project.name,
              })}
              onClick={() => chooseWorkspace("")}
            >
              <X className="size-3.5" />
            </Button>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  ref={toggle}
                  variant="ghost"
                  size="icon"
                  className={[
                    iconButton,
                    "ms-auto aria-expanded:bg-transparent",
                  ].join(" ")}
                  aria-label={searching ? tr("Close search") : searchLabel}
                  aria-expanded={searching}
                  onClick={() =>
                    searching ? closeSearch() : setSearching(true)
                  }
                />
              }
            >
              {searching ? <X /> : <Search className="size-[18px]" />}
            </TooltipTrigger>
            <TooltipContent>
              {searching ? tr("Close search") : searchLabel}
            </TooltipContent>
          </Tooltip>
          {!chatSelectionSlot && <Subchats {...context} />}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-10 text-foreground md:pointer-fine:size-[34px]"
                  aria-label={
                    projects.length ? tr("New chat") : tr("Open repository")
                  }
                  disabled={busy || project?.source.offline || source?.offline}
                  onClick={create}
                />
              }
            >
              <PencilLine className="size-5" />
            </TooltipTrigger>
            <TooltipContent>
              {projects.length ? tr("New chat") : tr("Open repository")}
            </TooltipContent>
          </Tooltip>
        </div>
        {searching && (
          <div className="relative min-w-0 shrink-0">
            <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              autoComplete="off"
              ref={input}
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={search}
              className="h-10 border-transparent bg-muted pe-9 ps-9 text-base md:pointer-fine:h-9 [&::-webkit-search-cancel-button]:hidden"
              onChange={(event) => filter(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  closeSearch();
                  event.stopPropagation();
                }

                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  const results = event.currentTarget
                    .closest("nav")
                    ?.querySelectorAll<HTMLButtonElement>(
                      "[data-chat-result]:enabled",
                    );
                  if (results?.length) {
                    event.preventDefault();
                    results[
                      event.key === "ArrowUp" ? results.length - 1 : 0
                    ].focus();
                  }
                }
                if (event.key === "Enter" && query) {
                  const first = grouped
                    .flatMap((group) => group.rows)
                    .concat(archiveItems)
                    .find(({ row }) => !row.source.offline);
                  if (first) {
                    event.preventDefault();
                    open(first.row);
                  }
                }
              }}
            />
            {search && (
              <Button
                variant="ghost"
                size="icon"
                className="absolute inset-y-0 end-0 size-10 text-muted-foreground md:pointer-fine:size-[34px]"
                aria-label={tr("Clear search")}
                onClick={() => {
                  filter("");
                  input.current?.focus();
                }}
              >
                <X />
              </Button>
            )}
          </div>
        )}
        {source && (
          <div className="flex min-w-0 shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              className="h-11 min-w-0 shrink px-0 hover:bg-transparent md:pointer-fine:h-8"
              aria-label={tr("Remove device filter for {name}", {
                name: source.name,
              })}
              onClick={() => chooseDevice("")}
            >
              <span className="flex min-w-0 items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-(length:--text-ui)">
                <MonitorSmartphone />
                <span className="truncate">{source.name}</span>
                <X />
              </span>
            </Button>
          </div>
        )}
        {!dialog && error && (
          <p role="alert" className="wrap-anywhere text-xs text-danger">
            {error}
          </p>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col">
        {!grouped.length ? (
          <div className="min-h-12 flex-1 overflow-y-auto overscroll-contain px-4">
            <div className="flex min-h-full flex-col items-center justify-center gap-2.5 py-5 pb-10 text-center text-[0.8125rem] text-muted-foreground [overflow-wrap:anywhere]">
              {query ? (
                <Search className="size-6" />
              ) : (
                <Folder className="size-7 opacity-80" />
              )}
              <p role="status">
                {query
                  ? archived.length
                    ? tr("No active chats match your search.")
                    : tr("No chats match your search.")
                  : archived.length
                    ? tr("No active chats.")
                    : project
                      ? tr("No chats in this project yet.")
                      : source
                        ? tr("No chats on this device yet.")
                        : tr("No chats in your projects yet")}
              </p>
              {(query || project || source) && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-10 text-xs text-foreground md:pointer-fine:h-8"
                  onClick={() => {
                    clear();
                    input.current?.focus();
                  }}
                >
                  {tr("Clear filters")}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div
            data-chat-groups=""
            className="min-h-12 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
          >
            {grouped.map((section) => {
              const hidden = !query && collapsed.includes(section.key);
              const pinned = section.key === "Pinned";
              const projectGroup = grouping === "project" && !pinned;
              const active = grouping === "active" && !pinned;
              const waiting = section.rows.some(
                (item) => item.depth === 0 && needsYou(item),
              );
              const repo = section.rows[0].row.project;
              const heading =
                projectGroup && repo ? repo.name : tr(section.label);
              const machine =
                projectGroup && !source && sources.length > 1
                  ? section.rows[0].row.source.name
                  : undefined;
              return (
                <section
                  key={section.key}
                  data-chat-group={projectGroup ? "project" : "time"}
                  className="mb-2"
                >
                  <div className="chat-section-title relative flex items-center">
                    <h3 className="m-0 min-w-0 flex-1">
                      <Button
                        type="button"
                        variant="ghost"
                        aria-expanded={!hidden}
                        aria-label={
                          machine ? [heading, machine].join(" · ") : heading
                        }
                        aria-description={
                          waiting ? statusLabel("waiting", tr) : undefined
                        }
                        className="flex h-auto w-full min-w-0 items-center justify-start border-0 py-1 text-start aria-expanded:bg-transparent aria-expanded:hover:bg-foreground/[0.045]"
                        onClick={() =>
                          fold((keys) =>
                            hidden
                              ? keys.filter((k) => k !== section.key)
                              : [...keys, section.key],
                          )
                        }
                      >
                        <ChevronDown
                          className={
                            hidden
                              ? "size-3 -rotate-90 motion-safe:transition-transform"
                              : "size-3 motion-safe:transition-transform"
                          }
                        />
                        {projectGroup && !context.statusBar ? (
                          <ProjectLabel project={repo} name={heading} />
                        ) : projectGroup ? (
                          <>
                            <Folder className="size-3.5" />
                            <bdi
                              dir="auto"
                              className="truncate"
                              title={heading}
                            >
                              {heading}
                            </bdi>
                          </>
                        ) : (
                          <>
                            {pinned ? (
                              <Pin className="size-3.5" />
                            ) : active ? (
                              <Icon glyph={pulse} size={14} />
                            ) : (
                              <Clock className="size-3.5" />
                            )}
                            <span className="truncate">{heading}</span>
                          </>
                        )}
                        {!active && !pinned && (!projectGroup || hidden) && (
                          <span className="shrink-0 font-normal tabular-nums">
                            {section.rows.length}
                          </span>
                        )}
                        {hidden && waiting && (
                          <CircleHelp
                            className="size-3.5"
                            data-chat-status="waiting"
                          />
                        )}
                        {machine && (
                          <bdi className="ms-auto max-w-[38%] truncate font-normal">
                            {machine}
                          </bdi>
                        )}
                      </Button>
                    </h3>
                    {projectGroup && repo && context.newChat && (
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="size-9 shrink-0 text-muted-foreground md:pointer-fine:size-8"
                        aria-label={tr("Start chat in {name}", {
                          name: heading,
                        })}
                        title={tr("Start chat in {name}", { name: heading })}
                        disabled={busy || repo.source.offline}
                        onClick={() =>
                          context.newChat?.(repo.workspace.id, repo.source.peer)
                        }
                      >
                        <Plus className="size-3.5" />
                      </Button>
                    )}
                    {active && (
                      <Popover open={sorting} onOpenChange={setSorting}>
                        <PopoverTrigger
                          render={
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={tr("Sort chats")}
                              title={tr("Sort chats")}
                              className={`size-9 md:pointer-fine:size-8 ${waitingFirst ? "text-foreground" : "text-muted-foreground"}`}
                            />
                          }
                        >
                          <ArrowUpDown className="size-3.5" />
                        </PopoverTrigger>
                        <PopoverContent
                          align="end"
                          className="w-48 gap-0.5 p-1.5"
                        >
                          <PopoverTitle className="px-2 py-1 text-xs text-muted-foreground">
                            {tr("Sort chats")}
                          </PopoverTitle>
                          {sortOptions.map(({ label, priority }) => (
                            <Button
                              key={label}
                              type="button"
                              variant="ghost"
                              className="h-10 justify-between px-2 md:pointer-fine:h-8"
                              aria-pressed={waitingFirst === priority}
                              onClick={() => {
                                savePreference(waitingKey, String(priority));
                                setSorting(false);
                              }}
                            >
                              {tr(label)}
                              {waitingFirst === priority && (
                                <Check className="size-3.5" />
                              )}
                            </Button>
                          ))}
                        </PopoverContent>
                      </Popover>
                    )}
                  </div>
                  {!hidden && renderRows(section.rows, !projectGroup)}
                </section>
              );
            })}
          </div>
        )}
        <section
          data-chat-archive=""
          aria-label={tr("Archived chats")}
          className="flex max-h-1/2 shrink-0 flex-col"
        >
          <h3 className="m-0 shrink-0">
            <Button
              type="button"
              variant="ghost"
              aria-label={tr("Archive")}
              aria-expanded={archiveOpen}
              className="w-full justify-start border-0 aria-expanded:bg-transparent aria-expanded:hover:bg-foreground/[0.045]"
              onClick={() => setArchiveOpen((open) => !open)}
            >
              <Archive className="size-3.5" />
              {tr("Archive")}
              {archived.length > 0 && (
                <span className="ms-auto tabular-nums">
                  ({archived.length})
                </span>
              )}
              {archiveOpen && <ChevronDown className="size-3 rotate-180" />}
            </Button>
          </h3>
          {archiveOpen && (
            <div className="min-h-0 overflow-y-auto overscroll-contain [overflow-anchor:none]">
              {archiveItems.length ? (
                renderRows(archiveItems, true)
              ) : (
                <p
                  role="status"
                  className="px-2.5 py-2 text-xs text-muted-foreground"
                >
                  {query
                    ? tr("No archived chats match your search.")
                    : tr("No archived chats.")}
                </p>
              )}
            </div>
          )}
        </section>
      </div>
      {context.statusBar ? (
        context.statusBar.start(<Limits sources={sources} inline />)
      ) : (
        <Limits sources={sources} />
      )}
      {dialog && (
        <EditChat
          {...dialog}
          close={() => {
            edit(undefined);
            fail("");
          }}
          change={change}
          busy={busy}
          error={error}
        />
      )}
    </nav>
  );
}
