import { useTranslation } from "@inf.codes/i18n";
import { ActionList } from "@inf.codes/ui/components/action-list";
import { Button } from "@inf.codes/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import {
  Check,
  ChevronDown,
  Folder,
  ListSearch,
  PencilLine,
  Plus,
  Search,
  SquareTerminal,
  Trash2,
  X,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import {
  MenuHighlights,
  MenuOption,
} from "@inf.codes/ui/components/menu-motion";
import { MenuRows } from "@inf.codes/ui/components/menu-rows";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { Selection } from "@inf.codes/ui/components/selection";
import { StatusDot } from "@inf.codes/ui/components/status-dot";
import {
  memo,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useComputers } from "../devices/display";
import type { Project } from "../projects/model";
import type { Session } from "./model";

export type Machine = { node: string; online: boolean };

// Keep menu controls stable across unrelated snapshots without capturing an
// old terminal selection, pending flag or dispatch callback.
function useActions<T>(actions: T) {
  const ref = useRef(actions);
  useLayoutEffect(() => {
    ref.current = actions;
  }, [actions]);
  return ref;
}

export function Computer({
  nodes,
  current,
  select,
}: {
  nodes: Machine[];
  current: Machine;
  select: (node: string) => void;
}) {
  const { t } = useTranslation("terminal");
  const computer = useComputers();
  const active = computer(current.node);
  const status = (item: Machine) => t(item.online ? "online" : "offline");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            className="terminal-host"
            variant="ghost"
            size="sm"
            aria-label={t("machine", {
              node: active.fullName,
              status: status(current),
            })}
          />
        }
      >
        <span className="relative shrink-0">
          <active.Icon aria-hidden="true" />
          <StatusDot
            active={current.online}
            className={
              current.online ? "terminal-dot text-foreground" : "terminal-dot"
            }
          />
        </span>
        <span className="terminal-host-name truncate" title={active.fullName}>
          {active.label}
        </span>
        <ChevronDown className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("server")}</DropdownMenuLabel>
          {nodes.map((item) => {
            const device = computer(item.node);
            return (
              <DropdownMenuItem
                key={item.node}
                onClick={() => select(item.node)}
                className="min-h-9 gap-2"
              >
                <device.Icon aria-hidden="true" />
                <span className="truncate" title={device.fullName}>
                  {device.label}
                </span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {status(item)}
                </span>
                {item.node === current.node && <Check aria-hidden="true" />}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ProjectOptions = memo(
  function ProjectOptions({
    folders,
    open,
  }: {
    folders: Project[];
    open: RefObject<(id?: string) => void>;
  }) {
    return (
      <MenuRows
        items={folders}
        id="id"
        label={(project) => project.name}
        estimate={36}
      >
        {(project, row) => (
          <DropdownMenuItem
            key={project.id}
            onClick={() => open.current(project.id)}
            className="min-h-9 gap-2"
            {...row}
          >
            <Folder />
            <span className="truncate">{project.name}</span>
          </DropdownMenuItem>
        )}
      </MenuRows>
    );
  },
  (a, b) =>
    a.open === b.open &&
    (a.folders === b.folders ||
      (a.folders.length === b.folders.length &&
        a.folders.every(
          (item, index) =>
            item.id === b.folders[index].id &&
            item.name === b.folders[index].name,
        ))),
);

export function Create({
  disabled,
  node,
  folders,
  open,
}: {
  disabled: boolean;
  node: string;
  folders: Project[];
  open: (id?: string) => void;
}) {
  const { t } = useTranslation("terminal");
  const computer = useComputers();
  const label = t("newOn", { node: computer(node).fullName });
  const launch = useActions(open);
  return (
    <div className="flex shrink-0 items-center">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="terminal-icon"
        title={label}
        aria-label={label}
        disabled={disabled}
        onClick={() => open()}
      >
        <Plus aria-hidden="true" />
      </Button>
      {!!folders.length && (
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled}
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="terminal-arrow"
                title={t("inProject")}
                aria-label={t("inProject")}
              />
            }
          >
            <ChevronDown className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="end"
            className="w-64 [overflow-anchor:none]"
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t("inProject")}</DropdownMenuLabel>
              <ProjectOptions folders={folders} open={launch} />
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

type TabsProps = {
  items: Session[];
  active?: Session;
  select: (id: string) => void;
  rename: (tab: Session) => void;
  close: (tab: Session) => void;
};

export function Tabs({ items, active, select, rename, close }: TabsProps) {
  const { t } = useTranslation("terminal");
  const [menu, setMenu] = useState(false);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const resultsBox = useRef<HTMLDivElement>(null);
  const match = query.trim().toLocaleLowerCase();
  const results = useMemo(
    () =>
      match
        ? items.filter((tab) => tab.title.toLocaleLowerCase().includes(match))
        : items,
    [items, match],
  );
  // Keep the active tab in view even with hundreds of sessions on this server.
  const index = active ? items.indexOf(active) : 0;
  const start = Math.max(0, Math.min(index - 2, items.length - 5));
  function choose(id: string) {
    setMenu(false);
    select(id);
  }

  function search(text: string) {
    setQuery(text);
    resultsBox.current?.scrollTo(0, 0);
  }

  const actions = useActions({ choose, rename, close });
  const renderSession = useCallback(
    (tab: Session) => (
      <>
        <MenuOption
          type="button"
          size="sm"
          className="h-10 min-w-0 flex-1 justify-start gap-2 text-(length:--text-ui) font-normal md:h-8"
          onClick={() => actions.current.choose(tab.id)}
        >
          {tab === active ? (
            <Check />
          ) : (
            <SquareTerminal className="text-muted-foreground" />
          )}
          <span className="truncate">{tab.title}</span>
          {tab.exitCode !== null && (
            <span className="text-xs text-muted-foreground">
              ({tab.exitCode})
            </span>
          )}
        </MenuOption>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="size-9 md:size-7"
          aria-label={t("renameNamed", { title: tab.title })}
          onClick={() => {
            setMenu(false);
            actions.current.rename(tab);
          }}
        >
          <PencilLine />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="size-9 md:size-7"
          aria-label={t("closeNamed", { title: tab.title })}
          onClick={() => {
            setMenu(false);
            actions.current.close(tab);
          }}
        >
          <Trash2 />
        </Button>
      </>
    ),
    [active, actions, t],
  );

  return (
    <div className="terminal-tabs">
      <div className="terminal-strip">
        {items.slice(start, start + 5).map((tab) => (
          <div
            className="terminal-tab relative isolate"
            key={tab.id}
            data-selected={tab === active}
          >
            {tab === active && <Selection group="terminal-tab" />}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-w-0 shrink gap-1.5 px-2 font-normal"
              aria-pressed={tab === active}
              title={tab.title}
              onClick={() => select(tab.id)}
              onDoubleClick={() => rename(tab)}
            >
              <SquareTerminal className="size-3.5" aria-hidden="true" />
              <span className="truncate">{tab.title}</span>
              {tab.exitCode !== null && (
                <span className="text-xs">({tab.exitCode})</span>
              )}
            </Button>
            {tab === active && (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className="size-5 rounded-md"
                aria-label={t("closeNamed", { title: tab.title })}
                onClick={() => close(tab)}
              >
                <X aria-hidden="true" />
              </Button>
            )}
          </div>
        ))}
      </div>
      <Popover
        open={menu}
        onOpenChange={(value) => {
          setMenu(value);
          if (value) search("");
        }}
      >
        <PopoverTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              type="button"
              className="terminal-switch"
              aria-label={t("switch", { total: items.length })}
              title={t("all")}
            />
          }
        >
          <span className="terminal-title truncate">
            {active?.title ?? t("title")}
          </span>
          <ListSearch aria-hidden="true" className="terminal-list-icon" />
          <span className="terminal-count">{items.length}</span>
          <ChevronDown aria-hidden="true" className="terminal-title size-3" />
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="end"
          initialFocus={items.length > 6 ? input : false}
          finalFocus={() =>
            !document.activeElement?.closest(".terminal-screen")
          }
          className="max-h-[min(24rem,var(--available-height))] w-[min(21rem,calc(100vw-1rem))] gap-1 overflow-hidden"
        >
          <PopoverTitle className="sr-only">{t("all")}</PopoverTitle>
          {items.length > 6 && (
            <div className="flex shrink-0 items-center gap-2 border-b px-2 pb-1">
              <Search
                className="size-4 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                ref={input}
                placeholder={t("search")}
                aria-label={t("search")}
                value={query}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.nativeEvent.isComposing &&
                    results[0]
                  )
                    choose(results[0].id);
                }}
                className="rounded-none border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
              />
            </div>
          )}
          <MenuHighlights
            ref={resultsBox}
            data-list-viewport=""
            className="min-h-0 overflow-y-auto overscroll-contain [overflow-anchor:none]"
          >
            {!results.length && (
              <div className="p-3 text-xs text-muted-foreground">
                {t("noResults")}
              </div>
            )}
            <ActionList
              key={match}
              items={results}
              estimate={36}
              rowClassName="flex items-center rounded-lg"
            >
              {renderSession}
            </ActionList>
          </MenuHighlights>
        </PopoverContent>
      </Popover>
    </div>
  );
}
