import { useTranslation } from "@inf.codes/i18n";
import type { Installation } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import { Input } from "@inf.codes/ui/components/input";
import {
  ArrowUpDown,
  ChevronDown,
  type LucideIcon,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { ReactNode, Ref } from "react";
import { metadata, type Sort, sorting } from "./catalog";

export interface Filters {
  query: string;
  installedOnly: boolean;
  category: string;
  sort: Sort;
}

export const initialFilters: Filters = {
  query: "",
  installedOnly: false,
  category: "",
  sort: "default",
};

function Menu<Value extends string>({
  icon: Icon,
  label,
  value,
  items,
  choose,
  children,
}: {
  icon: LucideIcon;
  label: string;
  value: Value;
  items: { value: Value; label: string }[];
  choose: (value: Value) => void;
  children?: ReactNode;
}) {
  const selected = items.find((item) => item.value === value);
  const current = selected && selected !== items[0] ? selected.label : "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            aria-label={current ? `${label} · ${current}` : label}
            className="h-10 min-w-0 max-w-full justify-between gap-2 rounded-md border-foreground/25 bg-transparent px-2.5 text-[13px] text-muted-foreground transition-colors md:h-8 md:max-w-52 md:shrink dark:border-foreground/25 dark:bg-transparent pointer-coarse:min-h-11"
          >
            <Icon aria-hidden="true" className="size-3.5" />
            <span className="truncate">{current || label}</span>
            <ChevronDown aria-hidden="true" className="size-3.5" />
          </Button>
        }
      />
      <DropdownMenuContent
        align="end"
        className="w-max min-w-44 max-w-[min(20rem,calc(100vw-1rem))] p-1.5"
      >
        {children}
        <DropdownMenuRadioGroup value={value} onValueChange={choose}>
          {items.map((item) => (
            <DropdownMenuRadioItem
              key={item.value}
              value={item.value}
              label={item.label}
              closeOnClick
              className="min-h-8 text-[13px] [overflow-wrap:anywhere] pointer-coarse:min-h-11"
            >
              {item.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Toolbar({
  entries,
  input,
  filters,
  update,
  children,
}: {
  entries: readonly Installation[];
  input: Ref<HTMLInputElement>;
  filters: Filters;
  update: (next: Partial<Filters>) => void;
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation("plugins");
  const categories = new Set<string>();
  for (const entry of entries) {
    const category = metadata(entry, i18n.language).category;
    if (category) categories.add(category);
  }
  const options = Array.from(categories)
    .sort((a, b) => a.localeCompare(b, i18n.language))
    .map((value) => ({ value, label: value }));

  return (
    <>
      <div className="grid grid-cols-2 gap-2 md:flex md:flex-wrap md:items-center">
        <div className="relative col-span-2 min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={input}
            type="search"
            id="plugin-search"
            aria-label={t("search")}
            placeholder={t("search")}
            value={filters.query}
            onChange={(event) => update({ query: event.target.value })}
            className="h-11 rounded-md border-foreground/25 pl-8 focus-visible:border-ring/50 focus-visible:ring-1 focus-visible:ring-ring/20 md:h-8 md:text-[13px] dark:bg-transparent pointer-coarse:min-h-11"
          />
        </div>
        <Menu
          icon={SlidersHorizontal}
          label={t("category")}
          value={filters.category}
          choose={(category) => update({ category })}
          items={[{ value: "", label: t("allCategories") }, ...options]}
        >
          <DropdownMenuCheckboxItem
            closeOnClick
            checked={filters.installedOnly}
            onCheckedChange={(installedOnly) => update({ installedOnly })}
            className="min-h-8 text-[13px] pointer-coarse:min-h-11"
          >
            {t("installed")}
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
        </Menu>
        <Menu
          icon={ArrowUpDown}
          label={t("sort")}
          value={filters.sort}
          choose={(sort) => update({ sort })}
          items={sorting.map((value) => ({
            value,
            label: t(`sortBy.${value}`),
          }))}
        />
        {children}
      </div>
      {filters.installedOnly && (
        <Button
          className="mt-3 h-7 rounded-md text-xs pointer-coarse:min-h-10"
          variant="secondary"
          onClick={() => update({ installedOnly: false })}
          aria-label={t("showAll")}
        >
          {t("installed")}
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      )}
    </>
  );
}
