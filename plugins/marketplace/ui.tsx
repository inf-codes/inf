import back from "@iconify-icons/ph/arrow-left";
import plug from "@iconify-icons/ph/plug";
import close from "@iconify-icons/ph/x";
import { Button } from "@inf.codes/ui/components/button";
import {
  defineView,
  errorMessage,
  Icon,
  type PageProps,
  useArea,
  useCore,
  useViews,
} from "@inf.codes/ui-runtime";
import { useEffect, useRef, useState } from "react";
import {
  type Catalog,
  directory,
  type Entry,
  entries,
  type Filters,
  initial,
  search,
} from "./catalog";
import { listen } from "./launcher";
import { Collection, type Controls, Details, Toolbar } from "./presentation";
import { PluginIcon } from "./previews";
import { fetchMetadata, type RepositoryMetadata } from "./repositories";

const area = "workbench.pages/v1";

function Launcher({ page }: { page: string }) {
  const screens = useArea(area);
  const current = screens.activeId === page;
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
      title="Plugins"
      aria-label="Plugins"
      type="button"
      onClick={launch}
    >
      <Icon glyph={plug} size={20} />
    </Button>
  );
}

function Packages({ active }: PageProps) {
  const areaState = useArea(area);
  const { state, query, call, selected } = useCore();
  const views = useViews();
  const [catalog, setCatalog] = useState<Catalog>();
  const [metadata, setMetadata] = useState(
    () => new Map<string, RepositoryMetadata>(),
  );
  const downloads = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [installed, setInstalled] = useState(() => views?.list() ?? []);
  const [filters, setFilters] = useState<Filters>(initial);
  const [selectedId, select] = useState("");
  const [opened, tabs] = useState<string[]>([]);
  const list = useRef<HTMLElement>(null);
  const strip = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const source = selected === null ? catalog : undefined;
  const all = entries(
    installed,
    state?.plugins ?? [],
    source,
    directory,
    metadata,
  );
  const current = all.find((item) => item.id === selectedId);
  const categories = [...new Set(all.map((item) => item.category))].sort();
  const groups = search(all, filters);
  function open(entry: Entry) {
    select(entry.id);
    tabs((ids) => (ids.includes(entry.id) ? ids : [...ids, entry.id]));
  }
  function update(patch: Partial<Filters>) {
    setFilters((previous) => ({ ...previous, ...patch }));
    list.current?.scrollTo(0, 0);
  }
  function showList(focus = false) {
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
    const index = opened.indexOf(id);
    const rest = opened.filter((key) => key !== id);
    tabs(rest);
    if (id === selectedId) select(rest[index] ?? rest.at(-1) ?? "");
  }
  async function check(report = false) {
    if (report) loadDirectory(true);
    const [server, local] = await Promise.allSettled([
      selected === null ? query<Catalog>("market.list", {}) : undefined,
      views?.scan(),
    ]);
    const feed = server.status === "fulfilled" ? server.value : undefined;
    setCatalog(feed);
    if (server.status === "rejected") throw server.reason;
    if (local.status === "rejected") throw local.reason;
    if (!report) return;
    const available = entries(
      views?.list() ?? [],
      state?.plugins ?? [],
      feed,
    ).filter(
      (item) =>
        item.view?.candidate ||
        (item.installed && item.offer && item.version !== item.offer.version),
    ).length;
    const status = available
      ? [
          available,
          available === 1 ? "update available." : "updates available.",
        ].join(" ")
      : "No updates available.";
    setNotice(
      status +
        (feed?.configured === false
          ? " No server package feed configured."
          : selected !== null
            ? " Community updates require a local connection."
            : ""),
    );
  }
  async function run(action: () => Promise<void> | void) {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setInstalled(views?.list() ?? []);
      setBusy(false);
    }
  }
  const controls: Controls = {
    busy,
    open,
    change: (entry, action) =>
      void run(async () => {
        if (entry.kind === "Repository") return;
        const { view, id, offer } = entry;
        if (view && views) {
          if (action === "toggle") views.setEnabled(id, !view.enabled);
          else if (action === "rollback") view.restore?.();
          else if (action === "update") await views.update(id);
        } else if (offer && source && selected === null) {
          if (action === "toggle")
            await call("market.enable", { id, enabled: !offer.enabled });
          else if (action === "install")
            await call("market.install", {
              id,
              version: offer.version,
              revision: source.revision,
            });
          await check();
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
            aria-label="Close plugins"
            title="Back to workspace"
            onClick={areaState.back}
          >
            <Icon glyph={back} /> Back
          </Button>
        </div>
        <nav
          ref={strip}
          aria-label="Plugin tabs"
          className="flex min-w-0 items-center gap-1 overflow-x-auto"
        >
          <Button
            variant="ghost"
            className="gap-2 px-2 font-semibold text-muted-foreground aria-[current=page]:text-foreground"
            aria-current={!current ? "page" : undefined}
            onClick={() => showList()}
          >
            <Icon glyph={plug} />
            Plugins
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
                  aria-label={`Close ${item.title}`}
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
        {(error || views?.notice) && (
          <p
            role="alert"
            className="border-b border-border bg-muted px-5 py-3 text-danger wrap-anywhere"
          >
            {error || views?.notice}
          </p>
        )}
        <main
          aria-label="Plugins"
          ref={list}
          hidden={!!current}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain [&[hidden]]:hidden"
        >
          <div className="mx-auto max-w-[74rem] p-4 sm:p-6 lg:p-8">
            <h1 className="sr-only">Plugins</h1>
            <Toolbar
              input={input}
              categories={categories}
              filters={filters}
              update={update}
              check={() => run(() => check(true))}
              busy={busy}
            />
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
                <p role="status">No matching plugins</p>
                <Button
                  variant="link"
                  onClick={() => {
                    update(initial);
                    input.current?.focus();
                  }}
                >
                  Clear filters
                </Button>
              </div>
            )}
            <p className="mt-6 text-xs text-muted-foreground">
              Installing or updating a plugin grants all listed permissions.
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
