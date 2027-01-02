import back from "@iconify-icons/ph/arrow-left";
import plug from "@iconify-icons/ph/plug";
import close from "@iconify-icons/ph/x";
import { Button } from "@inf.codes/ui/components/button";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import {
  defineView,
  errorMessage,
  Icon,
  type PageProps,
  useArea,
  useCore,
  useI18n,
  useViews,
} from "@inf.codes/ui-runtime";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type Catalog,
  directory,
  type Entry,
  entries,
  type Filters,
  initial,
  search,
  serverSelection,
} from "./catalog";
import { listen } from "./launcher";
import { watchOfficial } from "./official";
import { Collection, type Controls, Details, Toolbar } from "./presentation";
import { PluginIcon } from "./previews";
import { fetchMetadata, type RepositoryMetadata } from "./repositories";

const area = "workbench.pages/v1";
type InstalledPlugin = { id: string; version: string };

function Launcher({ page }: { page: string }) {
  const { t: tr } = useI18n("ui");
  const screens = useArea(area);
  const current = screens.activeId === page;
  const { state, call } = useCore();
  const legacyNode =
    state?.official && state.official.refreshIntervalSeconds === undefined
      ? state.identity.nodeId
      : null;
  const watcher = useRef<ReturnType<typeof watchOfficial> | null>(null);
  useEffect(() => {
    if (!legacyNode) return;
    const active = watchOfficial(() => call("market.refresh", {}));
    watcher.current = active;
    return () => {
      active.stop();
      watcher.current = null;
    };
  }, [call, legacyNode]);
  useEffect(() => {
    if (current && legacyNode) void watcher.current?.check();
  }, [current, legacyNode]);
  const launch = () => screens.open(page);
  useEffect(
    () =>
      listen(window, (gesture) => {
        if (document.querySelector('[role="dialog"], [role="menu"]')) return;
        if (!current) launch();
        if (gesture === "keyboard")
          requestAnimationFrame(() =>
            document.getElementById("plugin-search")?.focus(),
          );
      }),
    [current, page, screens],
  );
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      aria-pressed={current}
      className="relative isolate size-11 rounded-xl text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground md:size-9 md:rounded-lg"
      title={tr("Plugins")}
      aria-label={tr("Plugins")}
      type="button"
      onClick={launch}
    >
      <Icon glyph={plug} size={20} />
    </Button>
  );
}

function Packages(props: PageProps) {
  const { selected, state } = useCore();
  return (
    <NodePackages
      key={JSON.stringify([selected, state?.identity.nodeId])}
      {...props}
    />
  );
}

function NodePackages({ active }: PageProps) {
  const { t: tr } = useI18n("ui");
  const areaState = useArea(area);
  const settings = useArea("settings.pages/v1");
  const { state, query, call, selected, local } = useCore();
  const views = useViews();
  const localDesktop =
    !!state &&
    selected === null &&
    typeof window !== "undefined" &&
    "__TAURI__" in window &&
    !!window.__TAURI__ &&
    !("ReactNativeWebView" in window);
  const selection = serverSelection(state?.plugins ?? []);
  const [server, setServer] = useState<{ selection?: string; feed: Catalog }>();
  const catalog = state?.official
    ? {
        ...(server?.feed ?? { revision: 0, plugins: [] }),
        official: state.official,
      }
    : server?.feed;
  const stale = !!server && server.selection !== selection;
  const readCatalog = useCallback(
    async () => ({
      selection,
      feed: await query<Catalog>("market.list", {}),
    }),
    [query, selection],
  );
  const [metadata, setMetadata] = useState(
    () => new Map<string, RepositoryMetadata>(),
  );
  const downloads = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [unavailable, setUnavailable] = useState("");
  const [installing, setInstalling] = useState(false);
  const [installed, setInstalled] = useState<InstalledPlugin>();
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  // Only re-read the server catalog after a package change. Scanning views
  // and fetching repository metadata on every chat event would be expensive.
  useSettingsRefresh({
    enabled: active && stale && !busy,
    read: readCatalog,
    interval: 5000,
    onData: (next) => {
      setServer(next);
      setSyncError("");
      setNotice("");
    },
    onError: (reason) => setSyncError(errorMessage(reason)),
  });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [filters, setFilters] = useState<Filters>(initial);
  const [selectedId, select] = useState("");
  const [opened, tabs] = useState<string[]>([]);
  const list = useRef<HTMLElement>(null);
  const strip = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const all = entries(
    views?.list() ?? [],
    state?.plugins ?? [],
    catalog,
    directory,
    metadata,
  );
  const current = all.find((item) => item.id === selectedId);
  // Installed clients report missing signed bundles as a text notice. Keep
  // the affected versions and replace their restart advice in Marketplace.
  const viewNotice = views?.notice ?? "";
  const missing = viewNotice.includes("Plugin versions don't match:");
  const canUpdate =
    missing ||
    (viewNotice &&
      all.some(
        ({ view }) =>
          view?.unified &&
          view.enabled &&
          state?.plugins.some(
            (plugin) =>
              plugin.id === view.id &&
              plugin.enabled !== false &&
              plugin.version !== view.version,
          ),
      ));
  const warning = missing
    ? viewNotice.replace(
        / Update and restart Inf on (?:both devices|this computer)\./,
        "",
      )
    : viewNotice;
  const missingHint =
    missing && unavailable === viewNotice
      ? catalog?.official?.localOnly
        ? tr(
            "This computer needs matching signed plugin files in its local catalog.",
          )
        : tr("Matching signed versions aren’t available on this computer yet.")
      : "";
  const categories = [...new Set(all.map((item) => item.category))].sort();
  const groups = search(all, filters);
  function open(entry: Pick<Entry, "id">) {
    select(entry.id);
    tabs((ids) => (ids.includes(entry.id) ? ids : [...ids, entry.id]));
  }
  function update(patch: Partial<Filters>) {
    setFilters((previous) => ({ ...previous, ...patch }));
    list.current?.scrollTo(0, 0);
  }
  function showList(focus = false) {
    setInstalled(undefined);
    select("");
    requestAnimationFrame(() => {
      if (focus)
        document
          .getElementById(`plugin-card-${selectedId}`)
          ?.focus({ preventScroll: true });
      else input.current?.focus({ preventScroll: true });
    });
  }
  function closeTab(id: string) {
    if (installed?.id === id) setInstalled(undefined);
    const index = opened.indexOf(id);
    const rest = opened.filter((key) => key !== id);
    tabs(rest);
    if (id === selectedId) select(rest[index] ?? rest.at(-1) ?? "");
  }
  async function refreshCatalog() {
    if (!catalog?.official) return "";
    try {
      await call("market.refresh", {});
      return "";
    } catch (reason) {
      // The selected computer may still have the signed copy we need offline.
      if (catalog.official.localOnly) return errorMessage(reason);
      return tr(
        "Could not check official plugins. Current versions remain available.",
      );
    }
  }
  async function check(report = false) {
    if (!mounted.current || !state) return;
    let refreshError = "";
    if (report) {
      loadDirectory(true);
      // The listing and scan below already read both local catalogs.
      if (!catalog?.official?.localOnly) refreshError = await refreshCatalog();
      if (!mounted.current) return;
      setError(refreshError);
    }
    const [remote, local] = await Promise.allSettled([
      readCatalog(),
      views?.scan(),
    ]);
    if (remote.status === "rejected") throw remote.reason;
    setServer(remote.value);
    setSyncError("");
    const { feed } = remote.value;
    if (local.status === "rejected") throw local.reason;
    if (!report || refreshError) return;
    const available = entries(
      views?.list() ?? [],
      state?.plugins ?? [],
      feed,
    ).filter(
      (item) =>
        item.installed &&
        (item.view?.candidate ||
          (item.offer && item.version !== item.offer.version)),
    ).length;
    if (feed.official?.pending || feed.official?.failed) return;
    if (feed.official && feed.official.active !== catalog?.official?.active) {
      setNotice(tr("Official plugins updated."));
      return;
    }
    if (
      feed.official?.blocked?.length ||
      views?.list().some((view) => view.blocked)
    )
      return;
    const status = available
      ? tr("updateCount", { count: available })
      : tr("No updates available.");
    const localOnly = !feed.official || feed.official.localOnly;
    setNotice(
      localOnly && feed.configured === false
        ? `${status} ${tr("No server package feed configured.")}`
        : status,
    );
  }
  async function run(action: () => Promise<void> | void) {
    if (busy) return;
    setInstalled(undefined);
    setError("");
    setUnavailable("");
    setNotice("");
    setBusy(true);
    try {
      await action();
    } catch (e) {
      // LocalViews retries in the background. A second copy of its notice
      // would keep the banner visible even after the next successful sync.
      const message = errorMessage(e);
      if (message !== views?.notice) setError(message);
    } finally {
      setBusy(false);
    }
  }
  function updateInterfaces() {
    if (!views) return;
    void run(async () => {
      setUpdating(true);
      let refreshError = "";
      try {
        refreshError = await refreshCatalog();
        if (!mounted.current) return;
        // scan applies the selected computer's signed, active versions in
        // place. Newer offers still need permission review on their cards.
        await views.scan();
        setNotice(tr("Plugin interfaces updated."));
      } catch (reason) {
        if (refreshError) setError(refreshError);
        setUnavailable(views.notice);
        throw reason;
      } finally {
        setUpdating(false);
      }
    });
  }
  function installFolder() {
    if (!active || !localDesktop) return;
    void run(async () => {
      setInstalling(true);
      try {
        // The native picker owns the path, permission prompt and installation.
        // A cancelled picker or declined prompt returns null.
        const result = await local<InstalledPlugin | null>(
          "plugins.installFolder",
          {},
        );
        if (!mounted.current || !result) return;
        try {
          // call refreshes the server snapshot before scanning new UI releases.
          const feed = await call<Catalog>("market.list", {});
          if (!mounted.current) return;
          setServer({ selection, feed });
          setSyncError("");
          await views?.scan();
        } finally {
          // Installation has already succeeded even if the refresh needs a retry.
          if (mounted.current) {
            setInstalled(result);
            open(result);
          }
        }
      } finally {
        setInstalling(false);
      }
    });
  }
  const controls: Controls = {
    remote: selected !== null,
    openUpdates:
      areaState.canOpen("inf.settings/settings") &&
      settings.canOpen("inf.settings/general")
        ? () => {
            areaState.open("inf.settings/settings");
            settings.open("inf.settings/general");
          }
        : undefined,
    busy,
    stale,
    open,
    change: (entry, action) =>
      void run(async () => {
        if (entry.kind === "Repository" || !state || !mounted.current) return;
        const { view, id, offer } = entry;
        if (entry.kind === "Interface + Server" && !view) {
          if (action === "toggle") await views?.setEnabled(id, !entry.enabled);
        } else if (view && views) {
          if (action === "toggle") await views.setEnabled(id, !view.enabled);
          else if (action === "rollback") {
            if (view.rollback) await views.rollback(id, view.rollback.version);
            else view.restore?.();
          } else if (action === "update" || action === "install") {
            await views.update(id, view.candidate?.version);
          }
        } else if (offer && catalog) {
          if (action === "toggle")
            await call("market.enable", { id, enabled: !offer.enabled });
          else if (action === "install")
            await call("market.install", {
              id,
              version: offer.version,
              revision: catalog.revision,
            });
          else if (action === "rollback" && offer.rollback)
            await call("market.rollback", {
              id,
              version: offer.rollback.version,
            });
          setServer({ feed: catalog });
        } else if (!view && !offer && !entry.required && action === "toggle") {
          await call("plugins.enable", { id, enabled: !entry.enabled });
        }
      }),
  };
  function loadDirectory(refresh = false) {
    downloads.current?.abort();
    downloads.current = new AbortController();
    void fetchMetadata(
      directory,
      (id, fields) => {
        setMetadata((previous) => new Map(previous).set(id, fields));
      },
      { signal: downloads.current.signal, refresh },
    );
  }
  useEffect(() => {
    if (!active) return;
    loadDirectory();
    return () => downloads.current?.abort();
  }, [active]);
  useEffect(() => {
    if (!active) return;
    void run(check);
    if (window.matchMedia("(min-width:768px) and (pointer:fine)").matches)
      input.current?.focus({ preventScroll: true });
  }, [active, selected]);
  useEffect(() => {
    if (!active) return;
    function keyboard(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector('[role="dialog"], [role="menu"]')
      )
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (current) showList(true);
        else if (filters.query) update({ query: "" });
        else areaState.back();
      }
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  });
  useEffect(() => {
    if (!selectedId) {
      strip.current?.scrollTo(0, 0);
      return;
    }
    strip.current
      ?.querySelector('[aria-current="page"]')
      ?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId]);
  const compact =
    !filters.category &&
    !filters.query.trim() &&
    !filters.installed &&
    filters.sort === "Default";
  return (
    <>
      <header className="workspace-titlebar" data-tauri-drag-region="">
        <div className="workspace-navigation">
          <Button
            variant="ghost"
            size="sm"
            className="h-9 shrink-0 gap-1 px-2 text-muted-foreground md:h-7"
            aria-label={tr("Close plugins")}
            title={tr("Back to workspace")}
            onClick={areaState.back}
          >
            <Icon glyph={back} /> {tr("Back")}
          </Button>
        </div>
        <nav
          ref={strip}
          aria-label={tr("Plugin tabs")}
          className="flex min-w-0 items-center gap-1 overflow-x-auto"
        >
          <Button
            variant="ghost"
            className="gap-2 px-2 font-semibold text-muted-foreground aria-[current=page]:text-foreground"
            aria-current={!current ? "page" : undefined}
            onClick={() => showList()}
          >
            <Icon glyph={plug} />
            {tr("Plugins")}
          </Button>
          {opened.map((id) => {
            const item = all.find((entry) => entry.id === id);
            if (!item) return null;
            return (
              <div
                key={id}
                className="flex shrink-0 items-center rounded-lg px-1 text-muted-foreground data-active:bg-card data-active:text-foreground"
                data-active={id === selectedId ? true : undefined}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  className="max-w-40 gap-1.5 px-1.5"
                  aria-current={id === selectedId ? "page" : undefined}
                  onClick={() => select(id)}
                >
                  <PluginIcon entry={item} size={15} />
                  <span className="truncate">{item.title}</span>
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={tr("Close {title}", { title: item.title })}
                  onClick={() => closeTab(id)}
                >
                  <Icon glyph={close} size={13} />
                </Button>
              </div>
            );
          })}
        </nav>
      </header>
      <div className="workspace-panels flex-col bg-canvas">
        {selected && (
          <div className="truncate border-b border-border px-5 py-2 text-xs text-muted-foreground">
            {tr("Managing plugins on")}{" "}
            <strong className="text-foreground">{selected}</strong>
          </div>
        )}
        {(error || syncError || warning || updating) && (
          <div className="flex max-h-[35%] shrink-0 flex-col gap-3 overflow-y-auto border-b border-border bg-muted px-5 py-3 md:flex-row md:items-center">
            <p
              role="alert"
              className="min-w-0 flex-1 text-danger wrap-anywhere"
            >
              {[error || syncError, warning, missingHint]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {(canUpdate || updating) && (
              <Button
                type="button"
                className="h-11 shrink-0 md:h-9"
                disabled={busy}
                aria-busy={updating}
                onClick={updateInterfaces}
              >
                {updating ? tr("Updating…") : tr("Update")}
              </Button>
            )}
          </div>
        )}
        {installed && installed.id === selectedId && (
          <p
            role="status"
            className="border-b border-border px-5 py-2 text-sm text-muted-foreground wrap-anywhere"
          >
            {tr("Installed")} {current?.title ?? installed.id}{" "}
            {installed.version}.
          </p>
        )}
        <main
          aria-label={tr("Plugins")}
          ref={list}
          hidden={!!current}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain [&[hidden]]:hidden"
        >
          <div className="mx-auto max-w-[74rem] p-4 sm:p-6 lg:p-8">
            <h1 className="sr-only">{tr("Plugins")}</h1>
            <Toolbar
              input={input}
              categories={categories}
              filters={filters}
              update={update}
              check={() => run(() => check(true))}
              busy={busy}
              installFolder={localDesktop ? installFolder : undefined}
              installing={installing}
            />
            {catalog?.official?.pending && (
              <p role="status" className="mt-4 text-sm text-muted-foreground">
                {tr(
                  "Busy plugins will update automatically when their work finishes.",
                )}
              </p>
            )}
            {notice && (
              <p role="status" className="mt-4 text-sm text-muted-foreground">
                {notice}
              </p>
            )}
            {groups.length ? (
              <div className="@container mt-6 space-y-8">
                {groups.map(([label, items]) => (
                  <Collection
                    key={label}
                    label={label}
                    compact={compact}
                    items={items}
                    controls={controls}
                  />
                ))}
              </div>
            ) : (
              <div className="mt-6 grid justify-items-center gap-2 py-12 text-muted-foreground">
                <p role="status">{tr("No matching plugins")}</p>
                <Button
                  variant="link"
                  onClick={() => {
                    update(initial);
                    input.current?.focus();
                  }}
                >
                  {tr("Clear filters")}
                </Button>
              </div>
            )}
            <p className="mt-6 text-xs text-muted-foreground">
              {tr(
                "Installing or updating a plugin grants all listed permissions.",
              )}
            </p>
          </div>
        </main>
        {current && (
          <Details
            key={current.id}
            entry={current}
            controls={controls}
            related={all.filter(
              (entry) =>
                !!current.publisher &&
                entry.publisher === current.publisher &&
                entry.source === current.source &&
                entry !== current,
            )}
            backToList={() => showList(true)}
            category={() => {
              showList();
              update({ ...initial, category: current.category });
            }}
          />
        )}
      </div>
    </>
  );
}
export default defineView((ui) => {
  const page = ui.pages.register({ area, id: "marketplace", render: Packages });
  ui.slots.add("workbench.tools/v1", () => <Launcher page={page} />);
});
