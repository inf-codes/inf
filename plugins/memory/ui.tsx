import brain from "@iconify-icons/ph/brain";
import { Button } from "@inf.codes/ui/components/button";
import {
  ChevronRight,
  Pin,
  Plus,
  Search,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  defineView,
  type PageProps,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";
import { limits, pageSize, pluginId } from "./contract";
import { MemoryDialog } from "./editor";
import {
  allChoice,
  type Choice,
  globalChoice,
  scopeChoices,
  scopeLabel,
  useRead,
} from "./session";

const area = "settings.pages/v1";

function Library({ choices }: { choices: Choice[] }) {
  const { t: tr, locale } = useI18n("ui");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(allChoice.value);
  const [offset, setOffset] = useState(0);
  const [editor, open] = useState<{ id?: string }>();
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery(search.trim());
      setOffset(0);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [search]);

  const scope =
    filter === allChoice.value || filter === globalChoice.value
      ? filter
      : "project";
  const { data, error, refresh } = useRead("review", {
    scope,
    projectId: scope === "project" ? filter : undefined,
    query: query || undefined,
    offset,
  });
  const pending = search.trim() !== query;
  return (
    <section className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="ui-hint min-w-48 flex-1">
          {tr(
            "Agents see global summaries and summaries for their project at the start of each turn. Full details stay on this computer until requested.",
          )}
        </p>
        <Button
          className="settings-action h-10 md:h-9"
          onClick={() => open({})}
        >
          <Plus aria-hidden="true" />
          {tr("Add memory")}
        </Button>
      </div>
      <div className="flex min-w-0 flex-wrap gap-2">
        <div className="relative min-w-44 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label={tr("Search memories")}
            placeholder={tr("Search memories")}
            maxLength={limits.query}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setNotice("");
            }}
            className="h-10 pl-9 md:h-9"
          />
        </div>
        <SelectField
          aria-label={tr("Filter by scope")}
          className="h-10 w-full min-w-0 sm:w-48 md:h-9"
          items={[allChoice, ...choices]}
          value={filter}
          onValueChange={(value) => {
            setFilter(value);
            setOffset(0);
            setNotice("");
          }}
        />
      </div>
      {notice && (
        <p role="status" className="ui-hint">
          {notice}
        </p>
      )}
      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {error}
          </p>
          <Button variant="outline" onClick={refresh}>
            {tr("Try again")}
          </Button>
        </div>
      ) : !data || pending ? (
        <p role="status" className="ui-hint">
          {tr("Loading memories…")}
        </p>
      ) : !data.memories.length ? (
        <div className="ui-empty" role="status">
          {query || offset || scope !== "all" ? (
            tr("No memories match this view.")
          ) : (
            <>
              <h3 className="ui-heading">{tr("No memories yet")}</h3>
              <p className="max-w-sm">
                {tr(
                  "Add a memory here or ask an agent to remember a project decision in chat.",
                )}
              </p>
            </>
          )}
        </div>
      ) : (
        <ul className="ui-group" aria-label={tr("Saved memories")}>
          {data.memories.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="group flex w-full min-w-0 items-center gap-3 rounded-lg py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={`Review and edit ${item.name} in ${scopeLabel(item.projectId, choices)}`}
                onClick={() => open({ id: item.id })}
              >
                <span className="grid min-w-0 flex-1 gap-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    {item.pinned && (
                      <Pin
                        aria-label={tr("Pinned")}
                        role="img"
                        className="size-4 shrink-0 text-primary"
                      />
                    )}
                    <span className="font-medium wrap-anywhere group-hover:underline">
                      {item.name}
                    </span>
                    <span
                      className="max-w-full truncate rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                      title={item.projectId ?? undefined}
                    >
                      {scopeLabel(item.projectId, choices)}
                    </span>
                  </span>
                  <span className="text-sm leading-5 wrap-anywhere">
                    {item.summary}
                  </span>
                  <span className="flex flex-wrap gap-x-3 text-xs leading-5 text-muted-foreground">
                    <span className="capitalize">{item.kind}</span>
                    <span>
                      {new Date(item.updatedAt).toLocaleDateString(locale)}
                    </span>
                    {item.tags.length > 0 && (
                      <span className="truncate">{item.tags.join(", ")}</span>
                    )}
                  </span>
                </span>
                <ChevronRight
                  className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
                  aria-hidden="true"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
      {(offset > 0 || data?.nextOffset !== undefined) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            className="min-h-10"
            variant="outline"
            disabled={!offset || pending}
            onClick={() => setOffset(offset - pageSize)}
          >
            {tr("Previous")}
          </Button>
          <span className="ui-hint">
            {tr("Page")} {offset / pageSize + 1}
          </span>
          <Button
            className="min-h-10"
            variant="outline"
            disabled={data?.nextOffset === undefined || pending}
            onClick={() => setOffset(data?.nextOffset ?? offset)}
          >
            {tr("Next")}
          </Button>
        </div>
      )}
      {editor && (
        <MemoryDialog
          id={editor.id}
          choices={choices}
          initialScope={scope === "all" ? null : filter}
          close={(message) => {
            open(undefined);
            if (!message) return;
            setNotice(message);
            setOffset(0);
            refresh();
          }}
        />
      )}
    </section>
  );
}

function Settings({ active }: PageProps) {
  const { t: tr } = useI18n("ui");
  const { state, error } = useCore();
  if (!active) return null;
  if (
    !state ||
    error ||
    !state.plugins.some(
      (item) => item.id === pluginId && item.enabled !== false,
    )
  )
    return (
      <p role="status" className="ui-empty">
        {tr(
          "Connect to the computer and enable Memory to review its saved entries.",
        )}
      </p>
    );
  return (
    <Library
      key={state.identity.nodeId}
      choices={scopeChoices(state.projects)}
    />
  );
}

export default defineView((ui) => {
  const page = ui.pages.register({ area, id: "settings", render: Settings });
  ui.navigation.add(area, {
    id: "settings",
    page,
    label: "Memory",
    icon: brain,
    order: 7,
  });
});
