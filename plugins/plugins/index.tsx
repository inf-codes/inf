import { useTranslation } from "@inf.codes/i18n";
import {
  type Installation,
  navigateTo,
  type Plugin,
  type PluginContext,
  useRoute,
} from "@inf.codes/plugin-sdk";
import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@inf.codes/ui/components/tabs";
import { ChevronRight, Plug, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ActivityButton } from "../workbench/activity";
import { changePlugin, metadata, search } from "./catalog";
import { listen } from "./launcher";
import { type Controls, PluginRow } from "./row";

interface ResultsProps extends Controls {
  entries: readonly Installation[];
  query: string;
  clear: () => void;
  installedOnly: boolean;
}

export function Results({
  entries,
  query,
  clear,
  installedOnly,
  ...controls
}: ResultsProps) {
  const { t, i18n } = useTranslation("plugins");
  const matches = search(entries, i18n.language, query, installedOnly);
  const optional = matches.filter(({ entry }) => !entry.required);
  const required = matches.filter(({ entry }) => entry.required);
  const filtering = query.trim().length > 0;
  const row = (result: (typeof matches)[number]) => (
    <PluginRow key={result.entry.manifest.id} result={result} {...controls} />
  );

  return (
    <>
      {!matches.length ? (
        <div className="space-y-2 py-10 text-center text-muted-foreground">
          <p role="status">{t(filtering ? "empty" : "noPlugins")}</p>
          {filtering && (
            <Button variant="link" className="min-h-11" onClick={clear}>
              {t("clear")}
            </Button>
          )}
        </div>
      ) : (
        <>
          <span className="sr-only" role="status">
            {t("matches", { count: matches.length })}
          </span>
          {optional.length > 0 && (
            <ul className="divide-y">{optional.map(row)}</ul>
          )}
          {required.length > 0 && (
            <details
              className="group mt-3 border-t"
              open={filtering || !optional.length}
            >
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-muted-foreground">
                <ChevronRight
                  className="size-4 group-open:rotate-90"
                  aria-hidden="true"
                />
                {t("builtins")}
                <Badge variant="secondary">{required.length}</Badge>
              </summary>
              <ul className="divide-y">{required.map(row)}</ul>
            </details>
          )}
        </>
      )}
    </>
  );
}

type Failure = {
  code: NonNullable<Awaited<ReturnType<typeof changePlugin>>>;
  entry: Installation;
};

function Store({ state, dispatch }: PluginContext) {
  const { t, i18n } = useTranslation("plugins");

  const searchInput = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  useEffect(() => {
    if (window.matchMedia("(min-width: 768px) and (pointer:fine)").matches)
      searchInput.current?.focus();
  }, []);

  const change: Controls["change"] = async (entry, operation) => {
    if (pending !== null) return;
    setPending(entry.manifest.id);
    setError(null);
    const code = await changePlugin(dispatch, entry, operation);
    if (code) setError({ code, entry });
    setPending(null);
  };
  const entries = Array.from(state.catalog.values());
  const hasEntries = entries.length > 0;
  const connected = Object.keys(state.nodes).length > 0;

  return (
    <>
      <p className="text-sm text-muted-foreground">
        {t(connected ? (hasEntries ? "hint" : "waiting") : "pair")}
      </p>
      {error && (
        <p
          role="alert"
          className="text-sm text-destructive [overflow-wrap:anywhere]"
        >
          {t(`errors.${error.code}`, {
            name: metadata(error.entry, i18n.language).title,
          })}
        </p>
      )}
      {hasEntries && (
        <>
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              id="plugin-search"
              ref={searchInput}
              placeholder={t("search")}
              aria-label={t("search")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-11 pl-9 focus-visible:border-ring/50 focus-visible:ring-1 focus-visible:ring-ring/20 sm:h-9"
            />
          </div>
          <Tabs defaultValue="catalog" className="min-h-36 flex-1 gap-3">
            <TabsList
              aria-label={t("title")}
              className="min-h-11 w-full shrink-0 sm:min-h-9"
            >
              <TabsTrigger className="transition-colors" value="catalog">
                {t("catalog")}
              </TabsTrigger>
              <TabsTrigger className="transition-colors" value="installed">
                {t("installed")}
              </TabsTrigger>
            </TabsList>
            {["catalog", "installed"].map((tab) => (
              <TabsContent
                key={tab}
                value={tab}
                className="-mx-3 min-h-0 basis-auto overflow-y-auto overscroll-contain px-3"
              >
                <Results
                  entries={entries}
                  query={query}
                  installedOnly={tab === "installed"}
                  pending={pending}
                  change={change}
                  clear={() => {
                    setQuery("");
                    searchInput.current?.focus();
                  }}
                />
              </TabsContent>
            ))}
          </Tabs>
        </>
      )}
    </>
  );
}
function Manager() {
  const { t } = useTranslation("plugins");
  const active = useRoute() === "/plugins";
  useEffect(() => {
    return listen(window, (gesture) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (active) {
        if (gesture === "keyboard")
          document.querySelector<HTMLInputElement>("#plugin-search")?.focus();
      } else navigateTo("/plugins");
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
function Page(context: PluginContext) {
  const { t } = useTranslation("plugins");
  return (
    <main className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto flex h-full max-w-[52rem] flex-col gap-4 p-4 text-sm sm:px-8 sm:py-8">
        <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
        <Store {...context} />
      </div>
    </main>
  );
}
export default {
  id: "plugins",
  slot: "activityBar",
  Component: Manager,
  contributions: { "page.plugins": Page },
} satisfies Plugin;
