import { useTranslation } from "@inf.codes/i18n";
import {
  navigateTo,
  type PluginContext,
  useRoute,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import { ChevronDown, Plug, X } from "@inf.codes/ui/components/icons";
import { Selection } from "@inf.codes/ui/components/selection";
import { useLayoutEffect, useRef, useState } from "react";
import { metadata } from "./catalog";
import { useCatalog } from "./community";
import { PluginIcon } from "./row";

export function usePluginId() {
  const route = useRoute();
  return route.startsWith("/plugins/") ? route.slice("/plugins/".length) : "";
}

export function PluginTabs({ state }: PluginContext) {
  const { t, i18n } = useTranslation("plugins");
  const id = usePluginId();
  const { entries } = useCatalog(state);
  const [opened, setOpened] = useState<string[]>([]);
  const active = useRef<HTMLDivElement>(null);
  const tabs = opened.flatMap((key) => {
    const entry = entries.get(key);
    return entry
      ? [{ entry, title: metadata(entry, i18n.language).title }]
      : [];
  });
  const selected = entries.has(id) ? id : "";

  useLayoutEffect(() => {
    if (selected && !opened.includes(selected))
      setOpened([...opened, selected]);
  }, [selected, opened]);

  useLayoutEffect(() => {
    const tab = active.current;
    if (!tab) return;
    const reveal = () =>
      tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [selected, tabs.length]);

  function close(key: string) {
    const visible = tabs.map(({ entry }) => entry.manifest.id);
    const index = visible.indexOf(key);
    const rest = visible.filter((tab) => tab !== key);
    setOpened(rest);
    if (key !== id) return;
    const next = rest[index] ?? rest.at(-1);
    navigateTo(next ? `/plugins/${next}` : "/plugins", true);
  }

  return (
    <nav
      aria-label={t("tabs")}
      className="flex min-w-0 items-center gap-1 text-(length:--text-ui) max-md:flex-1"
    >
      <Button
        variant="ghost"
        size="sm"
        onClick={() => navigateTo("/plugins")}
        aria-current={id ? undefined : "page"}
        className="h-10 gap-2 px-1.5 font-semibold text-muted-foreground aria-[current=page]:text-foreground md:h-7"
      >
        <Plug aria-hidden="true" className="size-4 text-muted-foreground" />
        <span className={tabs.length ? "hidden md:inline" : ""}>
          {t("title")}
        </span>
        <span
          aria-hidden="true"
          className={
            tabs.length
              ? "hidden text-muted-foreground md:inline"
              : "text-muted-foreground"
          }
        >
          /
        </span>
        <span className={tabs.length ? "max-[400px]:sr-only" : ""}>
          {t("catalog")}
        </span>
      </Button>
      <div className="scrollbar-hide flex min-w-0 gap-1 overflow-x-auto overscroll-contain p-1 max-md:flex-1 max-md:snap-x max-md:snap-mandatory">
        {tabs.map(({ entry, title }) => {
          const key = entry.manifest.id;
          return (
            <div
              key={key}
              ref={id === key ? active : undefined}
              data-active={id === key || undefined}
              className="relative isolate flex max-w-full shrink-0 snap-center items-center rounded-md text-muted-foreground hover:bg-muted data-active:text-foreground max-md:w-full"
            >
              {id === key && <Selection group="plugin-tab" />}
              <Button
                variant="ghost"
                size="sm"
                className="h-10 min-w-0 shrink justify-start gap-2 pr-1 pl-2 hover:bg-transparent max-md:flex-1 md:h-7 dark:hover:bg-transparent"
                aria-current={id === key ? "page" : undefined}
                onClick={() => navigateTo(`/plugins/${key}`)}
                title={title}
              >
                <PluginIcon entry={entry} className="size-3.5" />
                <span className="truncate md:max-w-40">{title}</span>
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("closeTab", { name: title })}
                className="size-9 md:size-6"
                onClick={() => close(key)}
              >
                <X aria-hidden="true" className="size-3.5" />
              </Button>
            </div>
          );
        })}
      </div>
      {tabs.length > 1 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-9 md:size-7"
                aria-label={t("tabs")}
              >
                <ChevronDown aria-hidden="true" />
              </Button>
            }
          />
          <DropdownMenuContent
            align="end"
            className="w-max max-w-[min(22rem,calc(100vw-1rem))] p-1.5"
          >
            {tabs.map(({ entry, title }) => (
              <DropdownMenuItem
                key={entry.manifest.id}
                aria-current={id === entry.manifest.id ? "page" : undefined}
                onClick={() => navigateTo(`/plugins/${entry.manifest.id}`)}
                className="min-h-8 text-(length:--text-ui) [overflow-wrap:anywhere] aria-[current=page]:font-semibold pointer-coarse:min-h-11"
              >
                <PluginIcon entry={entry} className="size-3.5" />
                {title}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </nav>
  );
}
