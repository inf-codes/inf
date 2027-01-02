import carets from "@iconify-icons/ph/caret-up-down";
import funnel from "@iconify-icons/ph/funnel";
import { Button } from "@inf.codes/ui/components/button";
import { Check, Folders, Search, X } from "@inf.codes/ui/components/icons";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { Icon, type Project, useArea, useI18n } from "@inf.codes/ui-runtime";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Source } from "./sources";

const sections = [
  ["scheduled", "Scheduled"],
  ["active", "Active"],
  ["archived", "Archive"],
  ["jobs", "Jobs"],
] as const;
export type Section = (typeof sections)[number][0] | "detail";

export function Tabs({
  section,
  children,
}: {
  section: Section;
  children?: ReactNode;
}) {
  const { t: tr } = useI18n("ui");
  const area = useArea("workbench.pages/v1");
  const parent = section === "detail" ? area.routes.at(-2)?.page : undefined;
  return (
    <div className="auto-controls">
      <nav aria-label={tr("Automation sections")} className="auto-tabs">
        {sections.map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-current={
              section === key || parent === `inf.tasks-view/${key}`
                ? "page"
                : undefined
            }
            onClick={() => area.open(`inf.tasks-view/${key}`)}
          >
            {tr(label)}
          </button>
        ))}
      </nav>
      {children && <div className="auto-tools">{children}</div>}
    </div>
  );
}

export type Choice = Project & { key: string; owner: Source };
export function ProjectMenu({
  projects,
  selected,
  choose,
  multiple,
}: {
  projects: Choice[];
  selected?: Choice;
  choose: (value?: Choice) => void;
  multiple: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const [open, setOpen] = useState(false);
  const [query, search] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const rows = projects.filter((item) =>
    [item.name, item.path, item.owner.name]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  function pick(item?: Choice) {
    setOpen(false);
    choose(item);
  }
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) search("");
      }}
    >
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            aria-label={tr("Select project")}
            className="auto-project"
          />
        }
      >
        <Folders className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{selected?.name ?? tr("All projects")}</span>
        <Icon glyph={carets} size={14} />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={5}
        initialFocus={input}
        className="auto-chooser w-[min(360px,calc(100vw-20px))] gap-0 overflow-hidden p-0"
      >
        <PopoverTitle className="sr-only">{tr("Projects")}</PopoverTitle>
        <label className="auto-find-project">
          <Search className="size-4 shrink-0" />
          <input
            ref={input}
            type="search"
            placeholder={tr("Search projects…")}
            aria-label={tr("Search projects")}
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.nativeEvent.isComposing &&
                rows.length === 1
              )
                pick(rows[0]);
            }}
          />
        </label>
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          {!query.trim() && (
            <button
              type="button"
              className="auto-option"
              aria-pressed={!selected}
              onClick={() => pick()}
            >
              <span>{!selected && <Check className="size-4" />}</span>
              {tr("All projects")}
            </button>
          )}
          {rows.map((item) => (
            <button
              type="button"
              key={item.key}
              className="auto-option"
              aria-pressed={selected?.key === item.key}
              onClick={() => pick(item)}
            >
              <span>
                {selected?.key === item.key && <Check className="size-4" />}
              </span>
              <span className="grid min-w-0 gap-1">
                <span className="truncate font-medium">{item.name}</span>
                <span
                  className="truncate text-xs text-muted-foreground"
                  title={item.path}
                >
                  {multiple && `${item.owner.name} · `}
                  {item.path}
                </span>
              </span>
            </button>
          ))}
          {!rows.length && (
            <p className="p-4 text-muted-foreground">
              {query.trim()
                ? tr("No matching projects")
                : tr("No projects available")}
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

type Filter = { phase: string; kind: string };
export function Filters({
  filter,
  apply,
  query,
  search,
}: {
  filter: Filter;
  apply: (next: Filter) => void;
  query: string;
  search: (next: string) => void;
}) {
  const { t: tr } = useI18n("ui");
  const input = useRef<HTMLInputElement>(null);
  const count = Number(!!filter.phase) + Number(!!filter.kind);
  useEffect(() => {
    const focus = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "f" &&
        !e.altKey &&
        !e.shiftKey &&
        !document.querySelector('[role="dialog"]') &&
        input.current?.getClientRects().length
      ) {
        e.preventDefault();
        input.current.focus();
        input.current.select();
      }
    };
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, []);
  return (
    <>
      <Popover>
        <PopoverTrigger
          render={
            <Button variant="outline" size="sm" aria-label={tr("Filters")} />
          }
        >
          <Icon glyph={funnel} size={15} /> {tr("Filters")}
          {!!count && (
            <span className="rounded-full bg-muted px-1.5 text-xs">
              {count}
            </span>
          )}
        </PopoverTrigger>
        <PopoverContent align="end" className="w-48 gap-0.5">
          <PopoverTitle className="sr-only">{tr("Task filters")}</PopoverTitle>
          {(
            [
              [
                "phase",
                "Status",
                ["", "Scheduled", "Running", "Paused", "Finished"],
              ],
              ["kind", "Type", ["", "One-off", "Recurring"]],
            ] as const
          ).map(([field, label, options]) => (
            <fieldset key={field} className="grid gap-0.5">
              <legend className="px-2 py-1 text-xs text-muted-foreground">
                {label}
              </legend>
              {options.map((value) => (
                <Button
                  key={value}
                  size="sm"
                  variant="ghost"
                  className="justify-between pointer-coarse:min-h-10"
                  aria-pressed={filter[field] === value}
                  onClick={() => apply({ ...filter, [field]: value })}
                >
                  {value || tr("Any")}
                  {filter[field] === value && <Check />}
                </Button>
              ))}
            </fieldset>
          ))}
        </PopoverContent>
      </Popover>
      <div className="auto-search">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          ref={input}
          placeholder={tr("Search tasks…")}
          aria-label={tr("Search tasks")}
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              search("");
              input.current?.blur();
            }
          }}
        />
        {query && (
          <button
            type="button"
            aria-label={tr("Clear search")}
            onClick={() => {
              search("");
              input.current?.focus();
            }}
          >
            <X className="size-4" />
          </button>
        )}
      </div>
    </>
  );
}
