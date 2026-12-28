import { useTranslation } from "@inf.codes/i18n";
import { Button } from "@inf.codes/ui/components/button";
import {
  ChevronDown,
  Folder,
  Folders,
  FunnelX,
  type IconComponent,
  MonitorSmartphone,
  PencilLine,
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
import { cn } from "@inf.codes/ui/lib/utils";
import {
  type Ref,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useComputers } from "../devices/display";
import { type ProjectChoice, shortComputer, unassigned } from "./filters";

export const emptyFilters = { device: "", project: "", query: "" };

const iconButton = "size-10 text-muted-foreground md:pointer-fine:size-[34px]";
const selectStyle = "h-11 w-full shrink-0 md:pointer-fine:h-9";
const allProjectsIcon = <Folders aria-hidden="true" />;
const projectIcon = <Folder aria-hidden="true" />;

function ActiveFilter({
  icon: Icon,
  value,
  label,
  clear,
}: {
  icon: IconComponent;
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
          <Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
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
  projects: ProjectChoice[];
  selected?: ProjectChoice;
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
  name: (row: ProjectChoice) => string;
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
  newChat,
  nodes,
  projects,
  filters,
  selected,
  onChange,
}: FilterProps & {
  archived: boolean;
  newChat: () => void;
}) {
  const { t } = useTranslation("chat-list");
  const computer = useComputers();
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const deviceField = useRef<HTMLButtonElement>(null);
  const { device, project, query } = filters;
  const name = useCallback(
    ({ label, nodeId }: ProjectChoice) =>
      device ? label : `${label} · ${computer(nodeId).label}`,
    [device, computer],
  );
  const title = selected
    ? name(selected)
    : t(project ? "noProject" : "allProjects");
  const machine = device && computer(device);
  const searchLabel = t(archived ? "searchArchive" : "search");
  const toggleLabel = searching ? t("closeSearch") : searchLabel;

  useLayoutEffect(() => {
    if (searching) search.current?.focus({ preventScroll: true });
  }, [searching]);

  function closeSearch() {
    onChange({ ...filters, query: "" });
    setSearching(false);
    toggle.current?.focus({ preventScroll: true });
  }

  function clear(next: typeof emptyFilters) {
    onChange(next);
    trigger.current?.focus();
  }

  return (
    <header className="flex min-h-0 flex-col gap-1.5 overflow-y-auto overscroll-contain px-2 pt-2 pb-1 md:pointer-fine:pt-3 [@media(min-height:440px)]:shrink-0">
      <div className="flex shrink-0 items-center gap-0.5">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <Button
                ref={trigger}
                type="button"
                variant="ghost"
                className="h-10 min-w-0 shrink justify-start gap-1 px-2 text-base font-semibold md:pointer-fine:h-[34px] md:pointer-fine:text-[0.9375rem]"
                aria-label={`${title}, ${t("filters")}`}
                title={title}
              />
            }
          >
            <span className="truncate" dir="auto">
              {title}
            </span>
            <ChevronDown
              className="size-3.5 text-muted-foreground"
              aria-hidden="true"
            />
          </PopoverTrigger>
          <PopoverContent
            align="start"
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
            {(project || device || query.trim()) && (
              <Button
                type="button"
                variant="ghost"
                className={cn(
                  selectStyle,
                  "justify-start text-muted-foreground",
                )}
                onClick={() => {
                  onChange(emptyFilters);
                  setOpen(false);
                }}
              >
                <FunnelX aria-hidden="true" />
                {t("clear")}
              </Button>
            )}
          </PopoverContent>
        </Popover>
        {project && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-9 text-muted-foreground md:pointer-fine:size-7"
            aria-label={t("clearProject", { name: title })}
            onClick={() => clear({ ...filters, project: "" })}
          >
            <X className="size-3.5" aria-hidden="true" />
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
                className={cn(
                  iconButton,
                  "ms-auto aria-expanded:bg-transparent",
                )}
                aria-label={toggleLabel}
                aria-expanded={searching}
                onClick={() => (searching ? closeSearch() : setSearching(true))}
              />
            }
          >
            {searching ? (
              <X aria-hidden="true" />
            ) : (
              <Search className="size-[18px]" aria-hidden="true" />
            )}
          </TooltipTrigger>
          <TooltipContent role="tooltip">{toggleLabel}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  iconButton,
                  "text-foreground in-[:root[data-custom-frame]]:border-input in-[:root[data-custom-frame]]:bg-card",
                )}
                aria-label={t("newChat")}
                onClick={() => {
                  setSearching(false);
                  newChat();
                }}
              />
            }
          >
            <PencilLine className="size-5" aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent role="tooltip">{t("newChat")}</TooltipContent>
        </Tooltip>
      </div>
      {searching && (
        <div className="relative mx-1 min-w-0 shrink-0">
          <Search
            className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            ref={search}
            type="search"
            autoComplete="off"
            value={query}
            className={cn(
              "h-10 border-transparent bg-muted ps-9 text-base md:pointer-fine:h-9 [&::-webkit-search-cancel-button]:hidden",
              query && "pe-10 md:pointer-fine:pe-9",
            )}
            aria-label={searchLabel}
            placeholder={searchLabel}
            onChange={(event) =>
              onChange({ ...filters, query: event.target.value })
            }
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing)
                return;
              event.preventDefault();
              event.stopPropagation();
              closeSearch();
            }}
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
      )}
      {machine && (
        <div className="flex min-w-0 shrink-0 items-center gap-1">
          <ActiveFilter
            icon={machine.Icon}
            value={shortComputer(machine)}
            label={t("clearDevice", { name: machine.label })}
            clear={() => clear({ ...filters, device: "" })}
          />
          {(query.trim() || project) && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(iconButton, "ms-auto")}
              aria-label={t("clear")}
              onClick={() => clear(emptyFilters)}
            >
              <FunnelX aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
    </header>
  );
}
