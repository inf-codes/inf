import { useTranslation } from "@inf.codes/i18n";
import {
  type Installation,
  navigateTo,
  type Plugin,
  type PluginContext,
  useRoute,
} from "@inf.codes/plugin-sdk";
import { newerVersion } from "@inf.codes/plugin-sdk/community";
import { Button } from "@inf.codes/ui/components/button";
import { Plug, SearchX } from "@inf.codes/ui/components/icons";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActivityButton } from "../workbench/activity";
import {
  type CatalogEntry,
  changePlugin,
  metadata,
  type Result,
  search,
  sections,
} from "./catalog";
import { CommunityStatus, CommunityTools, useCatalog } from "./community";
import { Details } from "./details";
import { type Filters, initialFilters, Toolbar } from "./filters";
import { listen } from "./launcher";
import { LocalInstall } from "./local";
import { type Controls, PluginCard } from "./row";
import { PluginTabs, usePluginId } from "./tabs";

function Collection({
  category,
  results,
  compact,
  ...controls
}: Controls & {
  category: string;
  results: Result[];
  compact: boolean;
}) {
  const { t } = useTranslation("plugins");
  const [expanded, setExpanded] = useState(false);
  const preview = compact && results.length > 6;
  return (
    <section aria-label={category}>
      <div className="mb-3 flex min-h-7 items-center justify-between gap-2">
        <h2 className="ui-heading min-w-0 [overflow-wrap:anywhere] max-[380px]:text-sm">
          {category}
        </h2>
        {preview && (
          <Button
            variant="link"
            size="xs"
            aria-expanded={expanded}
            className="-my-1 px-1 text-(length:--text-ui) font-medium text-muted-foreground hover:text-foreground pointer-coarse:min-h-11"
            onClick={() => setExpanded(!expanded)}
          >
            {t(expanded ? "showLess" : "showAll")}
          </Button>
        )}
      </div>
      <ul className="grid grid-cols-1 gap-3 @min-[35rem]:grid-cols-2 @min-[54rem]:grid-cols-3">
        {(preview && !expanded ? results.slice(0, 6) : results).map(
          (result) => (
            <PluginCard
              key={result.entry.manifest.id}
              result={result}
              {...controls}
            />
          ),
        )}
      </ul>
    </section>
  );
}

interface ResultsProps extends Controls, Partial<Filters> {
  entries: readonly CatalogEntry[];
  clear: () => void;
}

export function Results({
  entries,
  query = "",
  clear,
  installedOnly = false,
  category = "",
  sort = "default",
  ...controls
}: ResultsProps) {
  const { t, i18n } = useTranslation("plugins");
  const matches = search(entries, i18n.language, query, installedOnly, {
    category,
    sort,
    uncategorized: t("uncategorized"),
  });
  const filtering = query.trim().length > 0 || !!category;
  if (!matches.length)
    return (
      <div className="ui-empty mt-6 py-12">
        <SearchX className="size-5" aria-hidden="true" />
        <p role="status">{t(filtering ? "empty" : "noPlugins")}</p>
        <Button variant="link" className="min-h-11" onClick={clear}>
          {t("clear")}
        </Button>
      </div>
    );

  const groups = sections(matches, i18n.language);
  return (
    <div className="@container mt-6 space-y-8">
      <span className="sr-only" role="status">
        {t("matches", { count: matches.length })}
      </span>
      {groups.map((group) => (
        <Collection
          key={group.category}
          {...group}
          compact={!filtering && !installedOnly && sort === "default"}
          {...controls}
        />
      ))}
    </div>
  );
}

type Failure = {
  code: NonNullable<Awaited<ReturnType<typeof changePlugin>>>;
  entry: Installation;
};

function Page({ state, dispatch }: PluginContext) {
  const { t, i18n } = useTranslation("plugins");
  const id = usePluginId();
  const { entries: all, community } = useCatalog(state, true);
  const selected = all.get(id);
  const entries = Array.from(all.values());
  const connected = Object.keys(state.nodes).length > 0;
  const [filters, setFilters] = useState(initialFilters);
  const [pending, setPending] = useState<string | null>(null);
  const disabled =
    pending !== null || !state.local || !state.nodes[state.local]?.online;
  const [error, setError] = useState<Failure | null>(null);
  const catalog = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const origin = useRef("");

  useLayoutEffect(() => {
    if (id) {
      if (!origin.current) origin.current = id;
      return;
    }
    const card = document.getElementById(`plugin-card-${origin.current}`);
    origin.current = "";
    if (card) {
      card.focus({ preventScroll: true });
      return;
    }
    // A category link opens a new result set. A hidden list cannot scroll.
    catalog.current?.scrollTo(0, 0);
    if (window.matchMedia("(min-width: 768px) and (pointer:fine)").matches)
      searchInput.current?.focus({ preventScroll: true });
  }, [id]);

  useEffect(() => {
    if (
      id &&
      !selected &&
      community?.status !== "idle" &&
      community?.status !== "loading"
    )
      navigateTo("/plugins", true);
  }, [id, selected, community?.status]);

  const change: Controls["change"] = async (entry, operation) => {
    if (pending !== null) return;
    setPending(entry.manifest.id);
    setError(null);
    const code = await changePlugin(dispatch, entry, operation);
    if (code) setError({ code, entry });
    setPending(null);
  };

  function update(patch: Partial<Filters>) {
    setFilters((current) => ({ ...current, ...patch }));
    catalog.current?.scrollTo(0, 0);
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas text-(length:--text-ui)">
      {error && (
        <p
          role="alert"
          className="border-b bg-muted px-5 py-3 [overflow-wrap:anywhere]"
        >
          {t(`errors.${error.code}`, {
            name: metadata(error.entry, i18n.language).title,
          })}
        </p>
      )}
      <main
        hidden={!!selected}
        ref={catalog}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="ui-reveal mx-auto max-w-[74rem] p-4 sm:p-6 lg:p-8">
          <h1 className="sr-only">{t("title")}</h1>
          {(!connected || !entries.length) && (
            <p className="mb-4 text-muted-foreground">
              {t(connected ? "waiting" : "pair")}
            </p>
          )}
          {entries.length > 0 && (
            <>
              <Toolbar
                entries={entries}
                input={searchInput}
                filters={filters}
                update={update}
              >
                {!selected && community && (
                  <>
                    <CommunityTools snapshot={community} />
                    <LocalInstall disabled={disabled} />
                  </>
                )}
              </Toolbar>
              {community && <CommunityStatus snapshot={community} />}
              <Results
                entries={entries}
                {...filters}
                pending={pending}
                change={change}
                clear={() => {
                  update(initialFilters);
                  searchInput.current?.focus();
                }}
              />
              <p className="mt-6 text-xs text-muted-foreground">{t("hint")}</p>
            </>
          )}
        </div>
      </main>
      {selected && (
        <Details
          key={id}
          entry={selected}
          entries={entries}
          pending={pending}
          change={change}
          onCategory={(category) => {
            origin.current = "";
            update({ ...initialFilters, category });
            navigateTo("/plugins");
          }}
        >
          {selected.offer &&
            (!("digest" in selected) ||
              newerVersion(
                selected.offer.version,
                selected.manifest.version,
              )) && (
              <LocalInstall
                key={selected.offer.sha256}
                offer={selected.offer}
                disabled={disabled}
              />
            )}
        </Details>
      )}
    </div>
  );
}

function Manager() {
  const { t } = useTranslation("plugins");
  const route = useRoute();
  const active = route === "/plugins" || route.startsWith("/plugins/");
  useEffect(() => {
    return listen(window, (gesture) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (active && gesture === "press") return;
      navigateTo("/plugins");
      if (gesture === "keyboard")
        requestAnimationFrame(() =>
          document.querySelector<HTMLInputElement>("#plugin-search")?.focus(),
        );
    });
  }, [active]);
  return (
    <ActivityButton
      icon={Plug}
      active={active}
      label={t("title")}
      onClick={() => navigateTo("/plugins")}
    />
  );
}

export default {
  id: "plugins",
  slot: "activityBar",
  Component: Manager,
  contributions: { "title.plugins": PluginTabs, "page.plugins": Page },
} satisfies Plugin;
