import { useTranslation } from "@inf.codes/i18n";
import { Button } from "@inf.codes/ui/components/button";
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
import { cn } from "@inf.codes/ui/lib/utils";
import {
  Archive,
  Folder,
  Folders,
  FunnelX,
  type LucideIcon,
  MessageCirclePlus,
  MonitorSmartphone,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { type Ref, useCallback, useMemo, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { type ProjectRow, unassigned } from "./filters";

export const emptyFilters = { device: "", project: "", query: "" };

const iconButton = "size-11 text-muted-foreground md:pointer-fine:size-9";
const selectStyle = "h-11 w-full shrink-0 md:pointer-fine:h-9";
const allProjectsIcon = <Folders aria-hidden="true" />;
const projectIcon = <Folder aria-hidden="true" />;

function ActiveFilter({
  icon: Icon,
  value,
  label,
  clear,
}: {
  icon: LucideIcon;
  value: string;
  label: string;
  clear: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            className="h-11 min-w-[min(5rem,36%)] shrink px-0 hover:bg-transparent md:pointer-fine:h-8"
            aria-label={label}
            onClick={clear}
          />
        }
      >
        <span className="flex min-w-0 items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-(length:--text-ui) group-hover/button:bg-accent">
          <Icon
            className="size-3.5 text-muted-foreground @max-[16rem]/filters:hidden"
            aria-hidden="true"
          />
          <span dir="auto" className="truncate">
            {value}
          </span>
          <X className="size-3.5 text-muted-foreground" aria-hidden="true" />
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-[min(18rem,90vw)] [overflow-wrap:anywhere]">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

interface FilterProps {
  nodes: string[];
  projects: ProjectRow[];
  selected?: ProjectRow;
  filters: typeof emptyFilters;
  onChange: (value: typeof emptyFilters) => void;
}

// Build the option lists only while the popover is mounted.
function FilterFields({
  deviceField,
  nodes,
  projects,
  selected,
  filters,
  name,
  onChange,
}: FilterProps & {
  deviceField: Ref<HTMLButtonElement>;
  name: (row: ProjectRow) => string;
}) {
  const { t } = useTranslation("chat-list");
  const computer = useComputers();
  const { device, project } = filters;
  const options = useMemo(() => {
    return [
      {
        value: "",
        label: t("allProjects"),
        icon: allProjectsIcon,
      },
      { value: unassigned, label: t("noProject"), icon: projectIcon },
      ...projects.map((row) => ({
        value: row.key,
        label: name(row),
        icon: projectIcon,
      })),
    ];
  }, [projects, name, t]);

  return (
    <>
      <SelectField
        ref={deviceField}
        aria-label={t("computer")}
        className={selectStyle}
        variant="ghost"
        value={device}
        onValueChange={(next) =>
          onChange({
            ...filters,
            device: next,
            project:
              next && selected?.nodeId !== next && project !== unassigned
                ? ""
                : project,
          })
        }
        items={[
          {
            value: "",
            label: t("allDevices"),
            icon: <MonitorSmartphone aria-hidden="true" />,
          },
          ...nodes.map((node) => {
            const { Icon, label } = computer(node);
            return {
              value: node,
              label,
              icon: <Icon aria-hidden="true" />,
            };
          }),
        ]}
      />
      <SelectField
        virtualized
        aria-label={t("project")}
        className={selectStyle}
        variant="ghost"
        value={project}
        onValueChange={(project) => onChange({ ...filters, project })}
        items={options}
      />
    </>
  );
}

export function ChatListHeader({
  archived,
  toggleArchive,
  newChat,
  nodes,
  projects,
  filters,
  selected,
  onChange,
}: FilterProps & {
  archived: boolean;
  toggleArchive: () => void;
  newChat: () => void;
}) {
  const { t } = useTranslation("chat-list");
  const computer = useComputers();
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const deviceField = useRef<HTMLButtonElement>(null);
  const { device, project, query } = filters;
  const name = useCallback(
    ({ item, nodeId }: ProjectRow) =>
      device ? item.name : `${item.name} · ${computer(nodeId).label}`,
    [device, computer],
  );
  const projectName = selected ? name(selected) : t("noProject");
  const machine = device && computer(device);
  const searchLabel = t(archived ? "searchArchive" : "search");
  const active = !!(device || project);

  function clear(next: typeof emptyFilters) {
    onChange(next);
    trigger.current?.focus();
  }

  return (
    <header className="flex min-h-0 flex-col gap-1 overflow-y-auto overscroll-contain px-2 pt-1.5 pb-1 [@media(min-height:440px)]:shrink-0">
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          className="h-11 min-w-0 flex-1 justify-start gap-2 px-2.5 text-sm font-semibold md:pointer-fine:h-9 in-[:root[data-custom-frame]]:border-input in-[:root[data-custom-frame]]:bg-card"
          onClick={newChat}
        >
          <MessageCirclePlus
            className="size-[18px]"
            strokeWidth={1.7}
            aria-hidden="true"
          />
          <span className="truncate">{t("newChat")}</span>
        </Button>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  iconButton,
                  "aria-pressed:w-auto aria-pressed:bg-accent aria-pressed:px-2 aria-pressed:text-foreground",
                )}
                aria-label={t("archiveTab")}
                aria-pressed={archived}
                onClick={toggleArchive}
              />
            }
          >
            {archived ? (
              <>
                {t("archiveTab")}
                <X className="size-3.5" aria-hidden="true" />
              </>
            ) : (
              <Archive
                className="size-[18px]"
                strokeWidth={1.6}
                aria-hidden="true"
              />
            )}
          </TooltipTrigger>
          <TooltipContent role="tooltip">
            {t(archived ? "exitArchive" : "archiveTab")}
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.6}
            aria-hidden="true"
          />
          <Input
            ref={search}
            type="search"
            value={query}
            className={cn(
              "h-11 border-transparent bg-muted ps-9 text-base md:pointer-fine:h-9 [&::-webkit-search-cancel-button]:hidden",
              query && "pe-11 md:pointer-fine:pe-9",
            )}
            aria-label={searchLabel}
            placeholder={searchLabel}
            onChange={(event) =>
              onChange({ ...filters, query: event.target.value })
            }
          />
          {query && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(iconButton, "absolute inset-y-0 end-0")}
              aria-label={t("clearSearch")}
              onClick={() => {
                onChange({ ...filters, query: "" });
                search.current?.focus();
              }}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
        <Popover open={open} onOpenChange={setOpen}>
          <Tooltip disabled={open}>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <Button
                      ref={trigger}
                      type="button"
                      variant="ghost"
                      size="icon"
                      className={cn(iconButton, active && "text-foreground")}
                      aria-label={t("filters")}
                    />
                  }
                />
              }
            >
              <SlidersHorizontal
                className="size-[18px]"
                strokeWidth={1.6}
                aria-hidden="true"
              />
            </TooltipTrigger>
            <TooltipContent role="tooltip">{t("filters")}</TooltipContent>
          </Tooltip>
          <PopoverContent
            align="end"
            initialFocus={deviceField}
            className="max-h-(--available-height) w-[min(18rem,calc(100vw-1rem),var(--available-width))] gap-1 overflow-y-auto overscroll-contain p-2"
          >
            <div className="flex shrink-0 items-center justify-between ps-2">
              <PopoverTitle>{t("filters")}</PopoverTitle>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={iconButton}
                aria-label={t("closeFilters")}
                onClick={() => setOpen(false)}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
            <FilterFields
              deviceField={deviceField}
              nodes={nodes}
              projects={projects}
              filters={filters}
              selected={selected}
              name={name}
              onChange={onChange}
            />
          </PopoverContent>
        </Popover>
      </div>
      {active && (
        <div
          className={cn(
            "flex min-w-0 shrink-0 items-center gap-1",
            device && project && "@container/filters",
          )}
        >
          {machine && (
            <ActiveFilter
              icon={machine.Icon}
              value={machine.label}
              label={t("clearDevice", { name: machine.label })}
              clear={() => clear({ ...filters, device: "" })}
            />
          )}
          {project && (
            <ActiveFilter
              icon={Folder}
              value={projectName}
              label={t("clearProject", { name: projectName })}
              clear={() => clear({ ...filters, project: "" })}
            />
          )}
          {(query.trim() || (device && project)) && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={cn(iconButton, "ms-auto")}
                    aria-label={t("clear")}
                    onClick={() => clear(emptyFilters)}
                  />
                }
              >
                <FunnelX aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent role="tooltip">{t("clear")}</TooltipContent>
            </Tooltip>
          )}
        </div>
      )}
    </header>
  );
}
