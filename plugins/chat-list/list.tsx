import { Button } from "@inf.codes/ui/components/button";
import {
  Archive,
  ChevronDown,
  Folder,
  FolderPlus,
  Folders,
  FunnelX,
  MessagesSquare,
  MonitorSmartphone,
  PencilLine,
  Pin,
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
  errorMessage,
  type Selection,
  useCore,
} from "@inf.codes/ui-runtime";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWorktreeBranches } from "./branches";
import { groupChats, type Row, useDirectory } from "./directory";
import { Limits } from "./limits";
import {
  type Action,
  type Change,
  ChatRow,
  confirmDeleteKey,
  EditChat,
} from "./row";
import { SubagentRows } from "./subagents";

export function ChatList(context: Selection) {
  const { state, selected } = useCore();
  const { sources, projects, rows, invoke } = useDirectory();
  const watchBranch = useWorktreeBranches();
  const [device, chooseDevice] = useState("");
  const [workspace, chooseWorkspace] = useState("");
  const [archived, archive] = useState(false);
  const [byProject, group] = useState(() => {
    try {
      return localStorage.getItem("inf.chat-list.grouping") !== "recent";
    } catch {
      return true;
    }
  });
  useLayoutEffect(
    () =>
      onPreference("inf.chat-list.grouping", (value) =>
        group(value !== "recent"),
      ),
    [],
  );
  const [search, filter] = useState("");
  const [collapsed, fold] = useState<string[]>([]);
  const [dialog, edit] = useState<Action>();
  const [busy, working] = useState(false);
  const [error, fail] = useState("");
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
  const query = search.trim().toLocaleLowerCase();
  const source = sources.find((item) => item.index.identity.nodeId === device);
  const options = projects.filter((item) => !source || item.source === source);
  const project = options.find((item) => item.key === workspace);
  const matching = rows.filter((row) => {
    if (
      !!row.chat.archived !== archived ||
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
      ].some((value) => value?.toLocaleLowerCase().includes(query))
    );
  });
  const grouped = groupChats(matching, byProject);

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
    archive(false);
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
    : "All projects";
  const searchLabel = archived ? "Search archive" : "Search chats";
  const iconButton =
    "size-10 text-muted-foreground md:pointer-fine:size-[34px]";
  const archiveCount = rows.filter(
    (row) =>
      row.chat.archived &&
      (!source || source === row.source) &&
      (!project || project === row.project),
  ).length;
  useEffect(() => {
    if (searching) input.current?.focus();
  }, [searching]);
  if (!state) return null;

  return (
    <nav
      aria-label="Projects and chats"
      className="flex min-h-0 min-w-0 flex-1 flex-col text-(length:--text-ui)"
    >
      <header className="flex min-h-0 flex-col gap-1.5 overflow-y-auto overscroll-contain px-2 pt-2 pb-1 md:pointer-fine:pt-3 [@media(min-height:440px)]:shrink-0">
        <div className="flex shrink-0 items-center gap-0.5">
          <Popover open={filters} onOpenChange={setFilters}>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  className="h-10 min-w-0 shrink justify-start gap-1 px-2 text-base font-semibold md:pointer-fine:h-[34px] md:pointer-fine:text-[0.9375rem]"
                  aria-label={[title, "Chat filters"].join(", ")}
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
                <PopoverTitle>Chat filters</PopoverTitle>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={iconButton}
                  aria-label="Close filters"
                  onClick={() => setFilters(false)}
                >
                  <X />
                </Button>
              </div>
              <SelectField
                aria-label="Filter by device"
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
                    label: "All devices",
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
                aria-label="Filter by project"
                className="h-11 w-full shrink-0 md:pointer-fine:h-9"
                variant="ghost"
                value={project?.key ?? ""}
                onValueChange={chooseWorkspace}
                items={[
                  { value: "", label: "All projects", icon: <Folders /> },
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
              <Button
                type="button"
                variant="ghost"
                className="h-10 justify-start text-muted-foreground md:pointer-fine:h-9"
                onClick={() => {
                  savePreference(
                    "inf.chat-list.grouping",
                    byProject ? "recent" : "project",
                  );
                  setFilters(false);
                }}
              >
                <MessagesSquare />
                {byProject ? "Group by date" : "Group by project"}
              </Button>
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
                Open repository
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
                  Clear filters
                </Button>
              )}
            </PopoverContent>
          </Popover>
          {project && (
            <Button
              variant="ghost"
              size="icon"
              className="size-9 text-muted-foreground md:pointer-fine:size-7"
              aria-label={["Remove project filter for", project.name].join(" ")}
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
                  aria-label={searching ? "Close search" : searchLabel}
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
              {searching ? "Close search" : searchLabel}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-10 text-foreground md:pointer-fine:size-[34px]"
                  aria-label={projects.length ? "New chat" : "Open repository"}
                  disabled={busy || project?.source.offline || source?.offline}
                  onClick={create}
                />
              }
            >
              <PencilLine className="size-5" />
            </TooltipTrigger>
            <TooltipContent>
              {projects.length ? "New chat" : "Open repository"}
            </TooltipContent>
          </Tooltip>
        </div>
        {searching && (
          <div className="relative mx-1 min-w-0 shrink-0">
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
                    .find((row) => !row.source.offline);
                  if (first) {
                    event.preventDefault();
                    open(first);
                  }
                }
              }}
            />
            {search && (
              <Button
                variant="ghost"
                size="icon"
                className="absolute inset-y-0 end-0 size-10 text-muted-foreground md:pointer-fine:size-[34px]"
                aria-label="Clear search"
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
              aria-label={["Remove device filter for", source.name].join(" ")}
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
                ? "No chats match your search."
                : archived
                  ? "No archived chats."
                  : project
                    ? "No chats in this project yet."
                    : source
                      ? "No chats on this device yet."
                      : "No chats in your projects yet"}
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
                Clear filters
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="min-h-12 flex-1 overflow-y-auto overscroll-contain px-2 pb-1 [overflow-anchor:none]">
          {grouped.map((section) => {
            const hidden = !query && collapsed.includes(section.key);
            const pinned = section.key === "Pinned";
            const machine =
              byProject && !source && sources.length > 1
                ? section.rows[0].source.name
                : undefined;
            return (
              <section key={section.key} className="mb-1.5">
                {pinned ? (
                  <h3 className="m-0 flex min-h-9 w-full items-center gap-1.5 px-2 text-[0.8125rem] font-normal text-foreground/75 md:pointer-fine:min-h-8 md:pointer-fine:text-xs">
                    <Pin className="size-[15px]" />
                    Pinned
                  </h3>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-expanded={!hidden}
                    aria-label={
                      machine
                        ? [section.label, machine].join(" · ")
                        : section.label
                    }
                    className="flex h-auto min-h-9 w-full items-center justify-start gap-1.5 border-0 px-2 py-1 text-start text-[0.8125rem] font-normal text-foreground/75 aria-expanded:bg-transparent aria-expanded:text-foreground/75 aria-expanded:hover:bg-foreground/[0.065] md:pointer-fine:min-h-8 md:pointer-fine:text-xs"
                    onClick={() =>
                      fold((keys) =>
                        hidden
                          ? keys.filter((k) => k !== section.key)
                          : [...keys, section.key],
                      )
                    }
                  >
                    {byProject && <Folder className="size-[15px]" />}
                    <span className="min-w-0 flex-1 truncate" dir="auto">
                      {section.label}
                    </span>
                    {machine && (
                      <span className="max-w-[42%] truncate">{machine}</span>
                    )}
                    <ChevronDown
                      className={
                        hidden
                          ? "size-3.5 -rotate-90 motion-safe:transition-transform"
                          : "size-3.5 motion-safe:transition-transform"
                      }
                    />
                  </Button>
                )}
                {!hidden && (
                  <div className="space-y-0.5">
                    {section.rows.map((row) => (
                      <Fragment
                        key={`${row.source.index.identity.nodeId}:${row.chat.id}`}
                      >
                        <ChatRow
                          row={row}
                          watchBranch={watchBranch}
                          showComputer={!source && sources.length > 1}
                          showLocation={!byProject || !!row.chat.pinned}
                          dialogOpen={!!dialog}
                          current={
                            row.source.peer === selected &&
                            context.chat?.id === row.chat.id
                          }
                          local={row.source.peer === selected}
                          busy={busy}
                          open={() => open(row)}
                          edit={(action) => {
                            fail("");
                            edit(action);
                          }}
                          change={change}
                        />
                        <SubagentRows
                          key={row.turn?.id}
                          row={row}
                          openChat={context.openChat}
                          folds={folds.current}
                        />
                      </Fragment>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
      <div className="shrink-0 px-2 py-2">
        <Button
          type="button"
          variant="ghost"
          aria-label="Archive"
          aria-pressed={archived}
          title={archived ? "Exit archive" : "Archive"}
          className="h-10 w-full justify-start gap-2 border-0 px-2 text-[0.8125rem] font-normal text-foreground/75 aria-pressed:bg-accent aria-pressed:text-foreground md:pointer-fine:h-9"
          onClick={() => archive(!archived)}
        >
          <Archive className="size-4" />
          Archive
          {archived ? (
            <X className="ms-auto size-4" />
          ) : archiveCount > 0 ? (
            <span className="ms-auto text-xs text-muted-foreground tabular-nums">
              {archiveCount}
            </span>
          ) : null}
        </Button>
      </div>
      <Limits sources={sources} />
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
