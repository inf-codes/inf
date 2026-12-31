import github from "@iconify-icons/ph/github-logo";
import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowLeft,
  ChevronDown,
  MessageSquare,
  Plus,
  RefreshCw,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { NativeSelect } from "@inf.codes/ui/components/native-select";
import { Textarea } from "@inf.codes/ui/components/textarea";
import {
  defineView,
  Icon,
  type Selection,
  useArea,
  useCore,
} from "@inf.codes/ui-runtime";
import { useId, useLayoutEffect, useState } from "react";
import { DetailView } from "./detail";
import {
  type ItemPage,
  type Kind,
  pluginId,
  type Repo,
  type RepositoryPage,
  type State,
  type Status,
  validRepo,
} from "./model";
import { Feedback, Revision, useAction, usePage, useRead } from "./session";

const area = "workbench.pages/v1";
type OpenChat = (id: string) => void;

function Refresh({
  refresh,
  loading,
}: {
  refresh: () => void;
  loading: boolean;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      onClick={refresh}
      disabled={loading}
      aria-label="Refresh"
    >
      <RefreshCw aria-hidden="true" />
    </Button>
  );
}

function Picker({ choose }: { choose: (repo: Repo) => void }) {
  const { data, refresh, footer, loading } = usePage<RepositoryPage>(
    "repositories",
    {},
  );
  const [query, search] = useState("");
  const input = query.trim();
  const matches = data?.nodes.filter((repo) =>
    repo.name.toLowerCase().includes(input.toLowerCase()),
  );
  const label = useId();
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Repositories</h2>
        <span className="ml-auto text-sm text-muted-foreground">
          {data?.viewer && `@${data.viewer}`}
        </span>
        <Refresh refresh={refresh} loading={loading} />
      </div>
      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (validRepo(input))
            choose({ name: input, issues: true, archived: false });
        }}
      >
        <Label htmlFor={label}>
          Filter this list or open a repository by name
        </Label>
        <div className="flex min-w-0 items-center gap-2">
          <Input
            id={label}
            autoCapitalize="none"
            spellCheck={false}
            placeholder="owner/repository"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <Button type="submit" disabled={!validRepo(input)}>
            Open
          </Button>
        </div>
      </form>
      {!!matches?.length && (
        <div className="divide-y overflow-hidden rounded-xl border bg-background">
          {matches.map((repo) => (
            <button
              key={repo.name}
              type="button"
              className="github-row flex items-center justify-between gap-3"
              onClick={() => choose(repo)}
            >
              <span className="font-medium">{repo.name}</span>
              {repo.archived && <Badge variant="outline">Archived</Badge>}
            </button>
          ))}
        </div>
      )}
      {data && !matches?.length && (
        <p className="text-sm text-muted-foreground">
          No matching repositories in this list. Enter the full owner and name
          to open one directly.
        </p>
      )}
      {footer}
    </>
  );
}

type Filter = { repo: string; kind: Kind; state: State };

function Items({
  filter,
  update,
  pick,
  select,
  create,
}: {
  filter: Filter;
  update: (filter: Filter) => void;
  pick: () => void;
  select: (number: number) => void;
  create: () => void;
}) {
  const { data, footer, refresh, loading } = usePage<ItemPage>("items", filter);
  const [query, search] = useState("");
  const { kind, state, repo } = filter;
  const disabled = data && kind === "issue" && !data.repository.issues;
  const needle = query.trim().toLowerCase();
  const matches = data?.nodes.filter((item) =>
    [
      item.title,
      `#${item.number}`,
      item.author,
      ...item.labels.map((x) => x.name),
      ...item.assignees.map((x) => x.name),
    ].some((s) => s.toLowerCase().includes(needle)),
  );
  return (
    <>
      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          className="min-w-0 shrink px-1 text-base font-semibold"
          onClick={pick}
          title="Change repository"
        >
          <span className="truncate">{repo}</span>
          <ChevronDown />
        </Button>
        <div className="ml-auto flex items-center gap-1">
          <Refresh loading={loading} refresh={refresh} />
          {data?.repository.issues && !data.repository.archived && (
            <Button onClick={create}>
              <Plus /> New issue
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1 rounded-xl bg-muted p-1">
          {(["issue", "pr"] as const).map((value) => (
            <Button
              key={value}
              variant="ghost"
              aria-pressed={kind === value}
              onClick={() => update({ repo, kind: value, state: "OPEN" })}
              className="aria-pressed:bg-background aria-pressed:shadow-sm"
            >
              {value === "issue" ? "Issues" : "Pull requests"}
            </Button>
          ))}
        </div>
        <NativeSelect
          aria-label="State"
          value={state}
          onChange={(e) =>
            update({ ...filter, state: e.target.value as State })
          }
        >
          <option value="OPEN">Open</option>
          <option value="CLOSED">Closed</option>
          {kind === "pr" && <option value="MERGED">Merged</option>}
        </NativeSelect>
      </div>
      {disabled ? (
        <p>
          This repository has issues disabled. Select Pull requests to see code
          changes.
        </p>
      ) : (
        <Input
          type="search"
          aria-label="Filter loaded items"
          placeholder="Filter loaded items by title, number, label or user"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      )}
      {!disabled && !!matches?.length && (
        <div className="divide-y overflow-hidden rounded-xl border bg-background">
          {matches.map((row) => (
            <button
              type="button"
              key={row.id}
              className="github-row grid gap-1.5"
              onClick={() => select(row.number)}
            >
              <span className="flex items-start gap-3">
                <span className="flex-1 font-medium">{row.title}</span>
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <MessageSquare className="size-3.5" aria-label="Comments" />
                  {row.commentCount}
                </span>
              </span>
              <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span>
                  #{row.number} · {row.author} ·{" "}
                  {new Date(row.updatedAt).toLocaleDateString()}
                </span>
                {row.labels.map((label) => (
                  <Badge key={label.id} variant="secondary">
                    {label.name}
                  </Badge>
                ))}
                {row.assignees.map((user) => (
                  <span key={user.id}>@{user.name}</span>
                ))}
              </span>
            </button>
          ))}
        </div>
      )}
      {!disabled && data && !matches?.length && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {needle
            ? "No matches in the loaded items."
            : `No ${state.toLowerCase()} ${kind === "issue" ? "issues" : "pull requests"}.`}
        </p>
      )}
      {footer}
    </>
  );
}

function CreateIssue({
  repo,
  created,
  cancel,
}: {
  repo: string;
  created: (n: number) => void;
  cancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const id = useId();
  const { busy, submit, notice } = useAction();
  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim())
          void submit<{ number: number }>(
            "create",
            { repo, title, body },
            (data) => created(data.number),
          );
      }}
    >
      <h2 className="text-lg font-semibold">New issue in {repo}</h2>
      <Label htmlFor={id}>Title</Label>
      <Input
        id={id}
        disabled={busy}
        maxLength={256}
        required
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <Label htmlFor={`${id}-body`}>Description</Label>
      <Textarea
        id={`${id}-body`}
        disabled={busy}
        maxLength={14000}
        className="min-h-44"
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      {notice}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !title.trim()}>
          {busy ? "Creating…" : "Create issue"}
        </Button>
      </div>
    </form>
  );
}

function Panel({ openChat }: { openChat: OpenChat }) {
  const { state, error, selected } = useCore();
  const screens = useArea(area);
  const {
    data,
    loading,
    error: failure,
    refresh,
  } = useRead<Status>("status", {});
  const [filter, setFilter] = useState<Filter>();
  const [item, select] = useState<number | "new">();
  const back = () => {
    if (item) select(undefined);
    else if (filter) setFilter(undefined);
    else screens.back();
  };
  const enabled = state?.plugins.some(
    (p) => p.id === pluginId && p.enabled !== false,
  );
  return (
    <>
      <header className="workspace-titlebar" data-tauri-drag-region="">
        <div className="workspace-navigation">
          <Button
            variant="ghost"
            size="sm"
            className="h-9 gap-1 px-2 text-muted-foreground md:h-7"
            onClick={back}
          >
            <ArrowLeft /> Back
          </Button>
        </div>
        <h1 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <Icon glyph={github} size={19} /> GitHub
        </h1>
        <span
          className="ml-3 truncate text-xs text-muted-foreground"
          title={selected ?? undefined}
        >
          {selected ? "Connected computer" : "This computer"}
        </span>
      </header>
      <div className="workspace-panels bg-canvas">
        <main
          className="github-page min-w-0 flex-1 overflow-y-auto overscroll-contain"
          aria-label="GitHub"
          key={JSON.stringify([filter, item])}
        >
          <div className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-5 text-sm sm:px-7">
            {error || !enabled ? (
              <p role="alert">{error || "Enable GitHub on this computer."}</p>
            ) : !data || failure ? (
              <Feedback loading={loading} error={failure} retry={refresh} />
            ) : !data.configured ? (
              <>
                <h2 className="text-lg font-semibold">Connect GitHub</h2>
                <p>
                  On this computer, open Settings → Secrets. Save a GitHub
                  access token with set <code>github</code> and key{" "}
                  <code>token</code>.
                </p>
                <Button className="w-fit" onClick={refresh} disabled={loading}>
                  Check connection
                </Button>
              </>
            ) : (
              <Revision.Provider value={data.revision}>
                {!filter ? (
                  <Picker
                    choose={(repo) =>
                      setFilter({
                        repo: repo.name,
                        kind: repo.issues ? "issue" : "pr",
                        state: "OPEN",
                      })
                    }
                  />
                ) : item === "new" ? (
                  <CreateIssue
                    repo={filter.repo}
                    cancel={back}
                    created={(n) => {
                      setFilter({
                        repo: filter.repo,
                        kind: "issue",
                        state: "OPEN",
                      });
                      select(n);
                    }}
                  />
                ) : item ? (
                  <DetailView
                    target={{
                      repo: filter.repo,
                      kind: filter.kind,
                      number: item,
                    }}
                    openChat={openChat}
                  />
                ) : (
                  <Items
                    filter={filter}
                    update={setFilter}
                    pick={back}
                    select={select}
                    create={() => select("new")}
                  />
                )}
              </Revision.Provider>
            )}
          </div>
        </main>
      </div>
    </>
  );
}

export default defineView((ui) => {
  let navigate: OpenChat | undefined;
  const page = ui.pages.register({
    area,
    id: "github",
    render: function GitHub({ active }) {
      const { state } = useCore();
      return active ? (
        <Panel key={state?.identity.nodeId} openChat={(id) => navigate?.(id)} />
      ) : null;
    },
  });
  ui.slots.add<Selection>("workbench.tools/v1", function Launcher(selection) {
    const screens = useArea(area);
    const { state } = useCore();
    useLayoutEffect(() => {
      navigate = (id) => {
        screens.clear();
        selection.openChat(id);
      };
      return () => {
        navigate = undefined;
      };
    }, [selection, screens]);
    if (!state?.plugins.some((p) => p.id === pluginId && p.enabled !== false))
      return null;
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-lg"
        aria-label="GitHub"
        title="GitHub"
        aria-pressed={screens.activeId === page}
        onClick={() => screens.open(page)}
        className="size-11 rounded-xl text-muted-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground md:size-9 md:rounded-lg"
      >
        <Icon glyph={github} size={21} />
      </Button>
    );
  });
});
