import { useTranslation } from "@inf.codes/i18n";
import type { Plugin, PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  ChevronRight,
  Pin,
  Plus,
  RotateCw,
  Search,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { SelectField } from "@inf.codes/ui/components/select";
import { useEffect, useMemo, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { inDeviceGroup } from "../devices/group";
import { useNodeProjects } from "../projects/use-folders";
import { Editor } from "./editor";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { readPage, type Summary } from "./model";

const limit = 20;

function Machine({
  node,
  nodes,
  choose,
  ...context
}: PluginContext & {
  node: string;
  nodes: string[];
  choose: (value: string) => void;
}) {
  const { t } = useTranslation("memory");
  const { state, dispatch } = context;
  const computer = useComputers();
  const { online, snapshot } = state.nodes[node];
  const revision = snapshot?.plugins.memory;
  const folders = useNodeProjects(state, node);
  const scopes = useMemo(
    () => [
      { value: "global", label: t("global") },
      ...folders.map(({ id, name }) => ({ value: id, label: name })),
    ],
    [folders, t],
  );
  const options = useMemo(
    () => [{ value: "all", label: t("all") }, ...scopes],
    [scopes, t],
  );
  const [filter, setFilter] = useState("all");
  const selected = useMemo(
    () => options.find(({ value }) => value === filter)?.value ?? "all",
    [options, filter],
  );
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<ReturnType<typeof readPage>>();
  const [editing, setEditing] = useState<{
    item?: Summary;
    trigger: HTMLButtonElement;
  }>();
  const add = useRef<HTMLButtonElement>(null);
  const query = search.trim();
  const refresh = () => setAttempt((n) => n + 1);

  useEffect(() => {
    if (!online) {
      setPage(undefined);
      return;
    }
    let live = true;
    const timer = window.setTimeout(
      () => {
        if (query && !/[\p{L}\p{N}]/u.test(query)) {
          setPage({ entries: [], total: 0 });
          return;
        }
        void dispatch(node, {
          plugin: "memory",
          action: "list",
          payload: {
            limit,
            offset,
            ...(query && { query }),
            ...(selected === "global"
              ? { scope: "global" }
              : selected === "all"
                ? {}
                : { scope: "project", projectId: selected }),
          },
        }).then(
          (result) => {
            if (!live) return;
            const next = readPage(result);
            if (next && offset > 0 && next.total <= offset) {
              setOffset(Math.max(0, Math.ceil(next.total / limit) - 1) * limit);
            } else setPage(next);
          },
          () => {
            if (live) setPage(null);
          },
        );
      },
      query ? 180 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [node, dispatch, online, revision, selected, query, attempt, offset]);

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]">
      <p className="ui-hint md:-mt-3">{t("intro")}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SelectField
          aria-label={t("computer")}
          value={node}
          onValueChange={choose}
          className="h-10 min-w-0 sm:h-8"
          items={nodes.map((id) => {
            const { Icon, label } = computer(id);
            return {
              value: id,
              label: state.nodes[id].online
                ? label
                : t("disconnected", { node: label }),
              icon: <Icon aria-hidden="true" />,
            };
          })}
        />
        <Button
          type="button"
          className="h-10 sm:h-8"
          ref={add}
          disabled={!online}
          onClick={(event) => setEditing({ trigger: event.currentTarget })}
        >
          <Plus aria-hidden="true" />
          {t("add")}
        </Button>
      </div>
      {online && (
        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(8rem,40%)]">
          <div className="relative min-w-0">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              aria-label={t("search")}
              className="h-10 pl-9 sm:h-9"
              value={search}
              placeholder={t("search")}
              maxLength={400}
              onChange={(event) => {
                if (event.target.value.trim() !== query) {
                  setPage(undefined);
                  setOffset(0);
                }
                setSearch(event.target.value);
              }}
            />
          </div>
          <SelectField
            virtualized
            className="h-10 w-full min-w-0 sm:h-9"
            aria-label={t("scope")}
            items={options}
            value={selected}
            onValueChange={(value) => {
              if (value === selected) return;
              setFilter(value);
              setOffset(0);
              setPage(undefined);
            }}
          />
        </div>
      )}
      {!online ? (
        <p role="status" className="ui-empty">
          {t("offline", { node: computer(node).label })}
        </p>
      ) : page === null ? (
        <div role="alert" className="ui-row ui-card px-4">
          {t("failed")}
          <Button variant="outline" type="button" onClick={refresh}>
            <RotateCw aria-hidden="true" />
            {t("retry")}
          </Button>
        </div>
      ) : page?.entries.length ? (
        <>
          <ul className="ui-group">
            {page.entries.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  aria-label={t("open", { name: entry.name })}
                  onClick={(event) =>
                    setEditing({ item: entry, trigger: event.currentTarget })
                  }
                  className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-md p-2 py-3 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <span className="grid min-w-0 flex-1 gap-1">
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      {entry.pinned && (
                        <Pin
                          aria-label={t("pinned")}
                          className="size-3.5 shrink-0"
                        />
                      )}
                      <span className="truncate">
                        {scopes.find(
                          ({ value }) =>
                            value === (entry.projectId ?? "global"),
                        )?.label ?? t("removed")}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{t(`kinds.${entry.kind}`)}</span>
                    </span>
                    <span dir="auto" className="text-sm font-medium">
                      {entry.summary}
                    </span>
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {[entry.name, ...entry.tags.map((tag) => `#${tag}`)].join(
                        "  ",
                      )}
                    </span>
                  </span>
                  <ChevronRight
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                </button>
              </li>
            ))}
          </ul>
          {page.total > limit && (
            <div className="flex items-center justify-between gap-2">
              <Button
                variant="outline"
                size="icon"
                aria-label={t("previous")}
                disabled={!offset}
                onClick={() => setOffset(offset - limit)}
              >
                <ArrowLeft aria-hidden="true" />
              </Button>
              <span className="text-xs text-muted-foreground" role="status">
                {t("range", {
                  from: offset + 1,
                  to: offset + page.entries.length,
                  total: page.total,
                })}
              </span>
              <Button
                variant="outline"
                size="icon"
                aria-label={t("next")}
                disabled={offset + limit >= page.total}
                onClick={() => setOffset(offset + limit)}
              >
                <ArrowRight aria-hidden="true" />
              </Button>
            </div>
          )}
        </>
      ) : (
        <p role="status" className="ui-empty">
          {t(
            !page
              ? "loading"
              : query || selected !== "all"
                ? "noMatches"
                : "empty",
          )}
        </p>
      )}
      {editing && (
        <Editor
          {...editing}
          node={node}
          scopes={scopes}
          online={online}
          defaultScope={selected === "all" ? "global" : selected}
          fallback={add}
          dispatch={dispatch}
          close={() => setEditing(undefined)}
          refresh={() => {
            setEditing(undefined);
            refresh();
          }}
        />
      )}
    </div>
  );
}

export function MemorySettings(context: PluginContext) {
  const { t } = useTranslation("memory");
  const { state } = context;
  const nodes = Object.keys(state.nodes).sort(
    (a, b) =>
      Number(b === state.local) - Number(a === state.local) ||
      Number(state.nodes[b].online) - Number(state.nodes[a].online) ||
      a.localeCompare(b),
  );
  const [selection, choose] = useState(nodes[0]);
  const node = nodes.includes(selection) ? selection : nodes[0];
  return node ? (
    <Machine
      key={node}
      {...context}
      node={node}
      nodes={nodes}
      choose={choose}
    />
  ) : (
    <p role="status" className="ui-empty">
      {t("noMachine")}
    </p>
  );
}

export default {
  id: "memory",
  optional: true,
  slot: "settings-only",
  Component: () => null,
  settings: [
    {
      id: "records",
      title: { ru: ru.title, en: en.title },
      order: 7,
      icon: <Brain aria-hidden="true" />,
      Component: inDeviceGroup(MemorySettings),
    },
  ],
} satisfies Plugin;
