import { Button } from "@inf.codes/ui/components/button";
import { Check, Copy, Scan, Search } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { useI18n, useSlotCatalog } from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";
import {
  catalog,
  type Filter,
  type Inspector,
  useInspector,
} from "./inspector";

const live: Filter[] = ["All", "Mounted", "Visible", "Empty"];
const idle: Filter[] = ["All", "Unowned"];

function Identifier({
  value,
  owner = false,
}: {
  value: string;
  owner?: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const [result, setResult] = useState<"copied" | "failed">();
  useEffect(() => {
    if (!result) return;
    const timeout = setTimeout(() => setResult(undefined), 2200);
    return () => clearTimeout(timeout);
  }, [result]);
  const label = `Copy ${owner ? "owner" : "slot name"} ${value}`;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <code
        className={
          owner
            ? "min-w-0 flex-1 select-all text-xs text-muted-foreground wrap-anywhere"
            : "min-w-0 flex-1 select-all text-[13px] font-semibold wrap-anywhere"
        }
      >
        {value}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-10 text-muted-foreground md:size-8"
        title={label}
        aria-label={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setResult("copied");
          } catch {
            setResult("failed");
          }
        }}
      >
        {result === "copied" ? (
          <Check aria-hidden="true" />
        ) : (
          <Copy aria-hidden="true" />
        )}
      </Button>
      <span
        role="status"
        className={
          result === "failed" ? "max-w-28 text-xs text-danger" : "sr-only"
        }
      >
        {result === "copied" && tr("Copied")}
        {result === "failed" && tr("Select the text to copy it manually.")}
      </span>
    </div>
  );
}

export function Catalog({
  inspector,
  onLocate,
}: {
  inspector: Inspector;
  onLocate?: () => void;
}) {
  const { t: tr } = useI18n("ui");
  const slots = useSlotCatalog();
  const { active, mounts, focus } = useInspector(inspector);
  const filters = active ? live : idle;
  const [filter, setFilter] = useState<Filter>("All");
  const [query, setQuery] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const selected = filters.includes(filter) ? filter : "All";
  const results = catalog(slots, mounts, query, selected);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          className="h-10 pl-9"
          aria-label={tr("Search by slot or owner")}
          placeholder={tr("Search by slot or owner")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            list.current?.scrollTo(0, 0);
          }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {filters.map((item) => (
          <Button
            key={item}
            type="button"
            size="sm"
            className="h-9 px-2 text-xs md:h-8"
            aria-pressed={selected === item}
            variant={selected === item ? "secondary" : "ghost"}
            onClick={() => {
              setFilter(item);
              list.current?.scrollTo(0, 0);
            }}
          >
            {item}
          </Button>
        ))}
        <span
          className="ml-auto text-xs text-muted-foreground tabular-nums"
          role="status"
        >
          {results.length} {results.length === 1 ? tr("slot") : tr("slots")}
        </span>
      </div>
      <ul
        aria-label={tr("Slot catalog")}
        ref={list}
        className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain border-t"
      >
        {!results.length && (
          <li className="py-8 text-center text-sm text-muted-foreground">
            {tr("No matching slots")}
          </li>
        )}
        {results.map(({ name, owners, count }) => {
          const label =
            focus === name ? "Show all slots" : `Highlight only ${name}`;
          return (
            <li key={name} className="py-2">
              <div className="flex items-center gap-1">
                <Identifier value={name} />
                {!!count?.visible && (
                  <Button
                    type="button"
                    variant={focus === name ? "secondary" : "ghost"}
                    size="icon"
                    className="size-10 md:size-8"
                    aria-label={label}
                    title={label}
                    aria-pressed={focus === name}
                    onClick={() => {
                      inspector.focus(focus === name ? undefined : name);
                      onLocate?.();
                    }}
                  >
                    <Scan aria-hidden="true" />
                  </Button>
                )}
              </div>
              {active && (
                <p className="text-xs text-muted-foreground tabular-nums">
                  {count
                    ? `${count.mounted} mounted · ${count.visible} visible${count.empty ? ` · ${count.empty} empty` : ""}`
                    : tr("Not mounted")}
                </p>
              )}
              {owners.length ? (
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-xs text-muted-foreground">
                    {owners.length === 1 ? tr("Owner") : tr("Owners")}
                  </span>
                  <div className="min-w-0 flex-1">
                    {owners.map((owner) => (
                      <Identifier key={owner} value={owner} owner />
                    ))}
                  </div>
                </div>
              ) : (
                <p className="mt-1 text-xs text-muted-foreground">
                  {tr("No owners")}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
