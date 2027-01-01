import carets from "@iconify-icons/ph/caret-up-down";
import funnel from "@iconify-icons/ph/funnel";
import { Button } from "@inf.codes/ui/components/button";
import {
  Check,
  ExternalLink,
  Folders,
  Plus,
  RefreshCw,
  Search,
  X,
} from "@inf.codes/ui/components/icons";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { Icon, useI18n } from "@inf.codes/ui-runtime";
import { type ReactElement, useEffect, useRef, useState } from "react";
import type { Kind, ProjectRepo } from "./model";
import { repoScope, useListings } from "./preload";
import { Feedback, TabPanel, useRead } from "./session";
import {
  initialFilter,
  parseSearch,
  projectMatches,
  searchText,
  type WorkFilter,
} from "./work-filter";
import { type Inspect, WorkTable } from "./work-table";

function ProjectIcon({ project }: { project?: ProjectRepo }) {
  if (!project)
    return <Folders className="size-4 shrink-0 text-muted-foreground" />;
  const initials = project.name
    .split(/[.\s_-]+/)
    .filter(Boolean)
    .map((s) => s[0])
    .slice(0, 2)
    .join("");
  return (
    <span aria-hidden="true" className="gh-avatar">
      {initials.toUpperCase()}
    </span>
  );
}

function ProjectMenu({
  projects,
  selected,
  choose,
  trigger,
  create = false,
}: {
  projects: ProjectRepo[];
  selected?: ProjectRepo;
  choose: (project?: ProjectRepo) => void;
  trigger: ReactElement;
  create?: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const [open, setOpen] = useState(false);
  const [query, search] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const options = projects.filter((project) => projectMatches(project, query));
  function pick(project?: ProjectRepo) {
    setOpen(false);
    choose(project);
  }
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) search("");
      }}
    >
      <PopoverTrigger render={trigger} />
      <PopoverContent
        align={create ? "end" : "start"}
        sideOffset={5}
        initialFocus={input}
        className="gh-project-menu w-[min(360px,calc(100vw-20px))] gap-0 overflow-hidden p-0"
      >
        <PopoverTitle className="sr-only">
          {create ? tr("Choose a project for the new issue") : tr("Projects")}
        </PopoverTitle>
        <label className="gh-project-search">
          <Search className="size-4 shrink-0" />
          <input
            ref={input}
            type="search"
            autoComplete="off"
            placeholder={tr("Search projects…")}
            value={query}
            onChange={(event) => search(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                options.length === 1 &&
                !event.nativeEvent.isComposing
              )
                pick(options[0]);
            }}
          />
        </label>
        <div className="gh-project-options">
          {!create && !query.trim() && (
            <button
              type="button"
              className="gh-option"
              onClick={() => pick()}
              aria-pressed={!selected}
            >
              <span>{!selected && <Check className="size-4" />}</span>
              {tr("All projects")}
            </button>
          )}
          {options.map((project) => (
            <button
              type="button"
              key={project.id}
              className="gh-option"
              onClick={() => pick(project)}
              aria-pressed={selected?.id === project.id}
            >
              <span>
                {selected?.id === project.id && <Check className="size-4" />}
              </span>
              <span className="grid min-w-0 gap-1">
                <span className="flex items-center gap-1.5">
                  <ProjectIcon project={project} />
                  <span className="truncate">{project.name}</span>
                </span>
                <span
                  className="truncate text-xs text-muted-foreground"
                  title={project.path}
                >
                  {project.path}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {project.repo}
                </span>
              </span>
            </button>
          ))}
          {!options.length && (
            <p className="p-4 text-sm text-muted-foreground">
              {tr("No matching projects.")}
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const labels = { OPEN: "Open", CLOSED: "Closed", MERGED: "Merged", ANY: "Any" };

function Filters({
  filter,
  apply,
}: {
  filter: WorkFilter;
  apply: (value: WorkFilter) => void;
}) {
  const { t: tr } = useI18n("ui");
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button size="sm" variant="outline" aria-label={tr("Filters")} />
        }
      >
        <Icon glyph={funnel} size={15} /> {tr("Filters")}
        {filter.state !== "OPEN" && (
          <span className="rounded-full bg-muted px-1.5 text-xs">1</span>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-44 gap-0.5">
        <PopoverTitle className="px-2 py-1 text-xs text-muted-foreground">
          {tr("Status")}
        </PopoverTitle>
        {(["OPEN", "CLOSED", "MERGED", "ANY"] as const).map((state) =>
          filter.kind === "issue" && state === "MERGED" ? null : (
            <Button
              key={state}
              variant="ghost"
              size="sm"
              className="justify-between"
              aria-pressed={state === filter.state}
              onClick={() => {
                apply({ ...filter, state });
                setOpen(false);
              }}
            >
              {labels[state]}
              {filter.state === state && <Check />}
            </Button>
          ),
        )}
      </PopoverContent>
    </Popover>
  );
}

export function Board({
  initialProject,
  changes,
  inspect,
  create,
}: {
  initialProject?: string;
  changes: number;
  inspect: Inspect;
  create: (repo: string) => void;
}) {
  const { t: tr } = useI18n("ui");
  const { data, loading, error, refresh } = useRead<{
    projects: ProjectRepo[];
  }>("projects", {});
  const projects = data?.projects ?? [];
  const [projectId, select] = useState(initialProject);
  const project = projects.find((p) => p.id === projectId);
  const [kind, setKind] = useState<Kind>(initialFilter.kind);
  const [filters, setFilters] = useState<Record<Kind, WorkFilter>>({
    pr: initialFilter,
    issue: { ...initialFilter, kind: "issue" },
  });
  const [queries, setQueries] = useState(() => ({
    pr: searchText(filters.pr),
    issue: searchText(filters.issue),
  }));
  const filter = filters[kind];
  const input = queries[kind];
  const edit = (value: string) => setQueries({ ...queries, [kind]: value });
  const [directory, showProjects] = useState(false);
  const [projectQuery, searchProjects] = useState("");
  const [revision, reload] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const listings = useListings();
  const repos = repoScope(projects, project);
  const apply = (value: WorkFilter) => {
    showProjects(false);
    setKind(value.kind);
    setFilters({ ...filters, [value.kind]: value });
    setQueries({ ...queries, [value.kind]: searchText(value) });
  };
  const choose = (value?: ProjectRepo) => {
    select(value?.id);
    showProjects(false);
    searchProjects("");
  };
  useEffect(() => {
    function focus(event: KeyboardEvent) {
      if (
        event.key.toLowerCase() === "f" &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        search.current?.getClientRects().length
      ) {
        event.preventDefault();
        search.current.focus();
        search.current.select();
      }
    }
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, []);
  const createButton = (
    <Button
      size="sm"
      aria-label={tr("New issue")}
      disabled={!projects.length}
      onClick={project ? () => create(project.repo) : undefined}
    >
      <Plus />
      {tr("New")}
    </Button>
  );
  const projectList = projects.filter((p) => projectMatches(p, projectQuery));
  return (
    <section className="gh-board">
      <div className="gh-top">
        <ProjectMenu
          projects={projects}
          selected={project}
          choose={choose}
          trigger={
            <Button
              variant="outline"
              size="sm"
              className="gh-current"
              aria-label={tr("Select project")}
            >
              <ProjectIcon project={project} />
              <span className="truncate">
                {project?.name || tr("All projects")}
              </span>
              <Icon glyph={carets} size={14} />
            </Button>
          }
        />
        {project && (
          <a
            className="gh-out"
            href={"https://github.com/" + project.repo}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={"Open " + project.repo + " on GitHub"}
            title={project.repo}
          >
            <ExternalLink className="size-4" />
            <span className="truncate">{project.repo}</span>
          </a>
        )}
        <Button
          className="ml-auto"
          variant="ghost"
          size="icon-sm"
          disabled={loading}
          onClick={() => {
            listings?.invalidateWork();
            refresh();
            reload((n) => n + 1);
          }}
          aria-label={tr("Refresh")}
        >
          <RefreshCw className={loading ? "animate-spin" : ""} />
        </Button>
        {project || !projects.length ? (
          createButton
        ) : (
          <ProjectMenu
            projects={projects}
            trigger={createButton}
            create
            choose={(p) => {
              if (p) create(p.repo);
            }}
          />
        )}
      </div>
      <div className="gh-controls">
        <nav aria-label={tr("GitHub work")} className="gh-tabs">
          {(["pr", "issue"] as const).map((tab) => (
            <button
              type="button"
              key={tab}
              aria-pressed={!directory && kind === tab}
              onClick={() => {
                showProjects(false);
                setKind(tab);
              }}
            >
              {tab === "pr" ? "PRs" : tr("Issues")}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={directory}
            onClick={() => showProjects(true)}
          >
            {tr("Projects")}
          </button>
        </nav>
        <div className="gh-tools">
          {!directory && <Filters filter={filter} apply={apply} />}
          <form
            className="gh-search"
            onSubmit={(event) => {
              event.preventDefault();
              if (!directory) apply(parseSearch(input, filter.kind));
            }}
          >
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input
              ref={search}
              spellCheck={false}
              autoCapitalize="none"
              maxLength={256}
              aria-label={
                directory ? tr("Search project list") : tr("Search GitHub")
              }
              placeholder={
                directory ? tr("Search projects…") : tr("Search GitHub…")
              }
              value={directory ? projectQuery : input}
              onChange={(e) =>
                (directory ? searchProjects : edit)(e.target.value)
              }
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (directory) searchProjects("");
                  else edit(searchText(filter));
                  search.current?.blur();
                }
              }}
            />
            {(directory ? projectQuery : input) && (
              <button
                type="button"
                aria-label={tr("Clear search")}
                onClick={() => {
                  if (directory) searchProjects("");
                  else
                    apply({
                      ...initialFilter,
                      kind: filter.kind,
                      state: "ANY",
                    });
                  search.current?.focus();
                }}
              >
                <X className="size-4" />
              </button>
            )}
          </form>
        </div>
      </div>
      {!directory && (filter.state !== "OPEN" || filter.query) && (
        <div className="gh-chips">
          {filter.state !== "OPEN" && (
            <button
              type="button"
              onClick={() => apply({ ...filter, state: "OPEN" })}
            >
              {tr("Status:")} <strong>{labels[filter.state]}</strong>
              <X className="size-3" />
            </button>
          )}
          {filter.query && (
            <button
              type="button"
              onClick={() => apply({ ...filter, query: "" })}
            >
              <span className="truncate">{filter.query}</span>
              <X className="size-3" />
            </button>
          )}
        </div>
      )}
      {!data || error ? (
        <div className="p-5">
          <Feedback loading={loading} error={error} retry={refresh} />
        </div>
      ) : !projects.length ? (
        <div className="gh-response">
          <h2 className="text-base font-medium">
            {tr("No GitHub projects yet")}
          </h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            {tr(
              "Open a project with a GitHub origin on this computer, then refresh.",
            )}
          </p>
        </div>
      ) : (
        <>
          <TabPanel active={directory}>
            <div className="gh-results">
              {projectList.map((p) => (
                <button
                  className="gh-project-row"
                  key={p.id}
                  type="button"
                  onClick={() => choose(p)}
                >
                  <ProjectIcon project={p} />
                  <span className="grid min-w-0 gap-1">
                    <strong className="truncate font-medium">{p.name}</strong>
                    <span className="truncate text-xs text-muted-foreground">
                      {p.path}
                    </span>
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {p.repo}
                  </span>
                </button>
              ))}
              {!projectList.length && (
                <div className="gh-response">{tr("No matching projects.")}</div>
              )}
            </div>
          </TabPanel>
          {repos.length > 256
            ? !directory && (
                <div className="gh-response">
                  {tr(
                    "Select a project to search up to 256 repositories at once.",
                  )}
                </div>
              )
            : (["pr", "issue"] as const).map((tab) => (
                <TabPanel
                  key={JSON.stringify([repos, filters[tab], revision, changes])}
                  active={!directory && kind === tab}
                >
                  <WorkTable
                    filter={filters[tab]}
                    repos={repos}
                    project={project}
                    inspect={inspect}
                  />
                </TabPanel>
              ))}
        </>
      )}
    </section>
  );
}
