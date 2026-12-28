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
import {
  ArrowUpDown,
  ChevronDown,
  type IconComponent,
  Search,
  SlidersHorizontal,
  X,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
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
  icon: IconComponent;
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
            className="h-11 min-w-0 max-w-full justify-between gap-1.5 bg-card px-2 sm:px-3 text-(length:--text-ui) text-muted-foreground md:h-9 md:max-w-52 md:shrink pointer-coarse:min-h-11"
          >
            <Icon aria-hidden="true" className="size-3.5 max-[360px]:hidden" />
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
              className="min-h-8 text-(length:--text-ui) [overflow-wrap:anywhere] pointer-coarse:min-h-11"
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
        <div className="relative col-span-2 min-w-0 flex-1 md:min-w-44">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={input}
            type="search"
            id="plugin-search"
            aria-label={t("search")}
            placeholder={t("search")}
            value={filters.query}
            onChange={(event) => update({ query: event.target.value })}
            className="h-11 bg-card pl-9 focus-visible:border-ring/50 focus-visible:ring-1 focus-visible:ring-ring/20 md:h-9 md:text-(length:--text-ui) pointer-coarse:min-h-11"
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
            className="min-h-8 text-(length:--text-ui) pointer-coarse:min-h-11"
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
