import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  FileCode2,
  ListChecks,
  MessageSquare,
  RefreshCw,
  X,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { NativeSelect } from "@inf.codes/ui/components/native-select";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { useCore, useI18n } from "@inf.codes/ui-runtime";
import {
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Body, Checks } from "./conversation";
import {
  type ChangedFile,
  type Choice,
  type Detail,
  type Field,
  freehand,
  link,
  type Note,
  type Page,
  type Reference,
  type Targets,
} from "./model";
import { Feedback, TabPanel, useAction, usePage, useRead } from "./session";

type Props = {
  target: Reference;
  openChat: (id: string) => void;
  workspaceId?: string;
};

function Agent({
  target,
  data,
  openChat,
  workspaceId,
  close,
}: Props & { data: Detail; close: () => void }) {
  const { t: tr } = useI18n("ui");
  const {
    data: options,
    loading,
    error,
    refresh,
  } = useRead<Targets>("targets", { repo: target.repo });
  const [picked, pick] = useState<string>();
  const [chosen, choose] = useState<string>();
  const { busy, submit, notice } = useAction();
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const label = useId();
  if (!options)
    return <Feedback loading={loading} error={error} retry={refresh} />;
  const { previous, workspaces, providers } = options;
  const workspace =
    picked === undefined
      ? (workspaces.find((w) => w.id === workspaceId) ??
        workspaces.find((w) => w.id === previous?.workspaceId) ??
        (workspaces.length === 1 ? workspaces[0] : undefined))
      : workspaces.find((w) => w.id === picked);
  // Full access always requires a fresh selection, even for a single agent.
  const suggested =
    previous?.providerId ??
    (providers.length === 1 ? providers[0].id : undefined);
  const selection = chosen ?? (suggested === freehand ? undefined : suggested);
  const provider = providers.find((p) => p.id === selection);
  const isFreehand = provider?.id === freehand;
  const confirm = () => {
    if (!workspace || !provider) return;
    const key = JSON.stringify([
      workspace.id,
      provider.id,
      data.id,
      data.updatedAt,
    ]);
    if (attempt.current?.key !== key) {
      attempt.current = {
        key,
        id:
          crypto.randomUUID?.() ??
          crypto.getRandomValues(new Uint32Array(4)).join("-"),
      };
    }
    void submit<{ chatId: string }>(
      "launch",
      {
        ...target,
        itemId: data.id,
        updatedAt: data.updatedAt,
        workspaceId: workspace.id,
        path: workspace.path,
        providerId: provider.id,
        confirmed: true,
        ...(isFreehand && { allowFullAccess: true }),
        operationId: attempt.current.id,
      },
      ({ chatId }) => openChat(chatId),
    );
  };
  return (
    <section className="github-box">
      <h3 className="font-semibold">
        {data.pull ? tr("Review pull request") : tr("Work on issue")} ·{" "}
        {target.repo}#{target.number}
      </h3>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={label}>
            {tr("Workspace for")} {target.repo}
          </Label>
          <NativeSelect
            className="w-full min-w-0"
            id={label}
            disabled={busy}
            value={workspace?.id ?? ""}
            onChange={(e) => pick(e.target.value)}
          >
            <option value="">{tr("Choose workspace")}</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.path}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={`${label}-agent`}>{tr("Agent")}</Label>
          <NativeSelect
            className="w-full min-w-0"
            id={`${label}-agent`}
            disabled={busy}
            value={provider?.id ?? ""}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">{tr("Choose agent")}</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      {!workspaces.length ? (
        <p>
          {tr("Open the repository as a workspace on this computer first.")}
        </p>
      ) : !providers.length ? (
        <p>{tr("Enable and configure an agent in Settings first.")}</p>
      ) : (
        <p className="text-muted-foreground">
          {isFreehand
            ? tr("Start with full access")
            : data.pull
              ? tr("Start a read-only review")
              : tr("Allow local changes")}
          {workspace && (
            <>
              {" "}
              {tr("in")}{" "}
              <code className="select-text text-foreground">
                {workspace.path}
              </code>
            </>
          )}
          {tr(". A new chat will send the title, link and description to")}{" "}
          {provider?.name ?? tr("the selected agent")}
          {tr(". Usage may incur charges.")}
        </p>
      )}
      {isFreehand && (
        <p className="text-sm font-medium">
          {tr(
            "Freehand can change files outside the workspace and run commands without asking, even during reviews.",
          )}
        </p>
      )}
      {notice}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={close}>
          {tr("Cancel")}
        </Button>
        <Button onClick={confirm} disabled={!workspace || !provider || busy}>
          {busy
            ? tr("Starting…")
            : isFreehand
              ? tr("Allow full access and start")
              : tr("Confirm and start")}
        </Button>
      </div>
    </section>
  );
}

type Change = (field: Field, id: string, action: "add" | "remove") => void;
function Choices({
  repo,
  field,
  selected,
  change,
  disabled,
}: {
  repo: string;
  field: Field;
  selected: Choice[];
  change: Change;
  disabled: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const { data, footer } = usePage<Page<Choice>>("choices", { repo, field });
  const [query, search] = useState("");
  const available = data?.nodes.filter(
    (c) =>
      !selected.some((s) => s.id === c.id) &&
      c.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <div className="grid min-w-0 gap-2">
      <Input
        aria-label={`Filter loaded ${field}`}
        placeholder={`Filter loaded ${field}`}
        type="search"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <div className="flex max-h-44 flex-wrap gap-1 overflow-y-auto">
        {available?.map((option) => (
          <Button
            key={option.id}
            className="max-w-full"
            variant="outline"
            disabled={disabled}
            onClick={() => change(field, option.id, "add")}
          >
            <span className="truncate">+ {option.name}</span>
          </Button>
        ))}
        {available?.length === 0 && (
          <p className="text-muted-foreground">
            {tr("No more matches on this page.")}
          </p>
        )}
      </div>
      {footer}
    </div>
  );
}

function Metadata({
  data,
  repo,
  change,
  disabled,
}: {
  data: Detail;
  repo: string;
  change: Change;
  disabled: boolean;
}) {
  const { t: tr } = useI18n("ui");
  const [editing, edit] = useState<Field>();
  return (
    <section className="grid gap-3">
      {(["assignees", "labels"] as const).map((field) => (
        <div key={field} className="grid min-w-0 gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="gh-side-label">{field}</h3>
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={editing === field}
              onClick={() => edit(editing === field ? undefined : field)}
            >
              {editing === field ? tr("Done") : `Edit ${field}`}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {data[field].length === 0 && (
              <span className="text-muted-foreground">
                {field === "labels" ? tr("No labels") : tr("No one assigned")}
              </span>
            )}
            {data[field].map((c) =>
              editing === field ? (
                <Button
                  key={c.id}
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  aria-label={`Remove ${c.name}`}
                  onClick={() => change(field, c.id, "remove")}
                >
                  {c.name}
                  <X />
                </Button>
              ) : (
                <Badge variant="secondary" key={c.id}>
                  {c.name}
                </Badge>
              ),
            )}
          </div>
          {editing === field && (
            <Choices
              repo={repo}
              field={field}
              selected={data[field]}
              change={change}
              disabled={disabled}
            />
          )}
        </div>
      ))}
    </section>
  );
}

function Files({ target }: { target: Reference }) {
  const { t: tr } = useI18n("ui");
  const { data, footer } = usePage<Page<ChangedFile>>("files", target);
  return (
    <>
      <ul className="divide-y">
        {data?.nodes.map((file) => (
          <li
            key={file.path}
            className="flex items-start justify-between gap-3 py-2"
          >
            <code className="select-text text-xs">{file.path}</code>
            <span className="gh-counts shrink-0">
              <span>+{file.additions}</span> <span>−{file.deletions}</span>
            </span>
          </li>
        ))}
      </ul>
      {!data?.nodes.length && data && <p>{tr("No files changed.")}</p>}
      {footer}
    </>
  );
}

function Timeline({
  target,
  section,
}: {
  target: Reference;
  section: "reviews" | "comments";
}) {
  const { t: tr, locale } = useI18n("ui");
  const { data, footer } = usePage<Page<Note>>(section, target);
  return (
    <>
      {data?.nodes.map((note) => (
        <article key={note.id} className="github-box">
          <div className="flex flex-wrap items-center gap-2">
            <strong>{note.author}</strong>
            {note.state && (
              <Badge variant="outline">{note.state.replaceAll("_", " ")}</Badge>
            )}
            <time
              className="text-xs text-muted-foreground"
              dateTime={note.createdAt}
            >
              {new Date(note.createdAt).toLocaleString(locale)}
            </time>
          </div>
          {note.body && <Body text={note.body} />}
        </article>
      ))}
      {data && !data.nodes.length && (
        <p className="text-muted-foreground">
          {tr("No")} {section} {tr("yet.")}
        </p>
      )}
      {footer}
    </>
  );
}

function Discussion({
  target,
  itemId,
  refresh,
  stamp,
}: {
  target: Reference;
  itemId: string;
  refresh: () => void;
  stamp: number;
}) {
  const { t: tr } = useI18n("ui");
  const [section, select] = useState<"comments" | "reviews">("comments");
  const [draft, write] = useState("");
  const { busy, submit, notice } = useAction();
  const label = useId();
  return (
    <>
      <div className="flex flex-wrap gap-1 border-t pt-3">
        {(["comments", "reviews"] as const).map(
          (name) =>
            (name === "comments" || target.kind === "pr") && (
              <Button
                key={name}
                variant={section === name ? "secondary" : "ghost"}
                aria-pressed={section === name}
                className="capitalize"
                onClick={() => select(name)}
              >
                {name}
              </Button>
            ),
        )}
      </div>
      {section === "comments" && (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim())
              void submit("comment", { ...target, itemId, body: draft }, () => {
                write("");
                refresh();
              });
          }}
        >
          <Label className="sr-only" htmlFor={label}>
            {tr("Write a comment")}
          </Label>
          <Textarea
            id={label}
            value={draft}
            required
            disabled={busy}
            maxLength={14000}
            placeholder={tr("Write a comment")}
            onChange={(e) => write(e.target.value)}
          />
          {notice}
          <Button
            className="justify-self-end"
            type="submit"
            disabled={busy || !draft.trim()}
          >
            {busy ? tr("Posting…") : tr("Comment")}
          </Button>
        </form>
      )}
      {(["comments", "reviews"] as const).map((name) => (
        <TabPanel key={name + stamp} active={section === name}>
          <Timeline target={target} section={name} />
        </TabPanel>
      ))}
    </>
  );
}

type Section = "Conversation" | "Files" | "Checks";

export function DetailView({
  target,
  openChat,
  initialLaunch = false,
  back,
  scroller,
  workspaceId,
}: Props & {
  initialLaunch?: boolean;
  back: () => void;
  scroller: RefObject<HTMLElement | null>;
}) {
  const { t: tr, locale } = useI18n("ui");
  const { data, loading, error, refresh } = useRead<Detail>("detail", target);
  const { state } = useCore();
  const { busy, submit, notice } = useAction();
  const [launch, show] = useState(initialLaunch);
  const [tab, chooseTab] = useState<Section>("Conversation");
  const offsets = useRef<Partial<Record<Section, number>>>({});
  const setTab = (next: Section) => {
    offsets.current[tab] = scroller.current?.scrollTop ?? 0;
    chooseTab(next);
  };
  useLayoutEffect(() => {
    if (scroller.current)
      scroller.current.scrollTop = offsets.current[tab] ?? 0;
  }, [tab, scroller]);
  const [stamp, reload] = useState(0);
  const update = () => {
    refresh();
    reload((n) => n + 1);
  };
  if (!data) return <Feedback loading={loading} error={error} retry={update} />;
  const { pull } = data;
  const disabled = busy || loading || !!error;
  const base = { ...target, itemId: data.id };
  const updated = new Date(data.updatedAt);
  const title =
    data.state === "MERGED"
      ? "Merged"
      : data.state === "CLOSED"
        ? "Closed"
        : pull?.isDraft
          ? "Draft"
          : "Open";
  const days = Math.max(
    0,
    Math.floor((Date.now() - updated.getTime()) / 86400000),
  );
  const when =
    days === 0 ? "Today" : days === 1 ? "Yesterday" : days + " days ago";
  return (
    <div className="gh-item">
      <header className="gh-info">
        <div className="gh-actions">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={tr("Back to results")}
            onClick={back}
          >
            <ChevronRight className="rotate-180" />
          </Button>
          <a
            className="gh-crumb"
            href={link(target)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className="truncate">
              {target.repo.split("/")[0]} /{" "}
              <strong>{target.repo.split("/")[1]}</strong>
            </span>
            <span>·</span>
            <code>#{target.number}</code>
            <ArrowUpRight className="size-3.5" />
          </a>
          <Button
            className="ml-auto"
            size="sm"
            variant="outline"
            disabled={disabled}
            aria-expanded={launch}
            onClick={() => show(!launch)}
          >
            <ArrowRight /> {pull ? tr("Review with agent") : tr("Send agent")}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tr("Refresh")}
            disabled={disabled}
            onClick={update}
          >
            <RefreshCw className={loading ? "animate-spin" : ""} />
          </Button>
        </div>
        <h2 className="select-text">{data.title}</h2>
        <div className="gh-byline">
          <span className="gh-status" data-state={title}>
            {title}
          </span>
          <strong>{data.author}</strong>
          {pull && (
            <>
              <code>{pull.baseRefName}</code>
              <ArrowLeft className="size-3.5 text-muted-foreground" />
              <code>{pull.headRefName}</code>
              <span className="gh-counts">
                <span>+{pull.additions.toLocaleString(locale)}</span>{" "}
                <span>−{pull.deletions.toLocaleString(locale)}</span>
              </span>
            </>
          )}
          <time
            className="ml-auto text-muted-foreground"
            dateTime={data.updatedAt}
            title={updated.toLocaleString(locale)}
          >
            {when}
          </time>
        </div>
        <nav className="gh-tabs" aria-label={tr("Item sections")}>
          <button
            type="button"
            aria-pressed={tab === "Conversation"}
            onClick={() => setTab("Conversation")}
          >
            <MessageSquare />
            {tr("Conversation")}
          </button>
          {pull && (
            <>
              <button
                type="button"
                aria-pressed={tab === "Checks"}
                onClick={() => setTab("Checks")}
              >
                <ListChecks />
                {tr("Checks")} <span>{pull.checks?.total ?? 0}</span>
              </button>
              <button
                type="button"
                aria-pressed={tab === "Files"}
                onClick={() => setTab("Files")}
              >
                <FileCode2 />
                {tr("Files")} <span>{pull.changedFiles}</span>
              </button>
            </>
          )}
        </nav>
      </header>
      {pull && (
        <div className="gh-merge-info" data-state={title}>
          <span />
          {title === "Merged"
            ? "Merged into " + pull.baseRefName
            : title === "Closed"
              ? tr("Closed without merging")
              : [
                  pull.isDraft
                    ? "Draft"
                    : pull.mergeable === "CONFLICTING"
                      ? "Merge conflicts"
                      : pull.mergeable === "MERGEABLE"
                        ? "No merge conflicts"
                        : "Checking mergeability",
                  pull.reviewDecision?.replaceAll("_", " ").toLowerCase(),
                ]
                  .filter(Boolean)
                  .join(" · ")}
        </div>
      )}
      <div className="gh-content">
        {launch && (
          <Agent
            workspaceId={workspaceId}
            target={target}
            data={data}
            openChat={openChat}
            close={() => show(false)}
          />
        )}
        {notice}
        {error && <Feedback loading={loading} error={error} retry={update} />}
        {tab === "Checks" && pull && (
          <Checks
            target={target}
            pull={pull}
            refresh={refresh}
            busy={disabled}
            expanded
          />
        )}
        <TabPanel key={stamp} active={tab === "Files"}>
          <Files target={target} />
        </TabPanel>
        <TabPanel active={tab === "Conversation"}>
          <div className="gh-columns">
            <div className="gh-conversation">
              <article className="gh-post">
                <header>
                  <strong>{data.author}</strong>
                  <time
                    dateTime={data.updatedAt}
                    title={updated.toLocaleString(locale)}
                  >
                    {tr("updated")} {when.toLowerCase()}
                  </time>
                </header>
                <Body text={data.body || "No description provided."} />
              </article>
              <Discussion
                target={target}
                itemId={data.id}
                stamp={stamp}
                refresh={update}
              />
            </div>
            <aside aria-label={tr("Item metadata")}>
              <Metadata
                data={data}
                repo={target.repo}
                disabled={disabled}
                change={(field, choiceId, action) =>
                  void submit(
                    "edit",
                    { ...base, field, choiceId, action },
                    refresh,
                  )
                }
              />
              {pull && (
                <>
                  <section>
                    <h3 className="gh-side-label">{tr("Reviewers")}</h3>
                    <span className="text-muted-foreground">
                      {pull.reviewers?.join(", ") ||
                        tr("No reviewers requested.")}
                    </span>
                  </section>
                  <Checks
                    target={target}
                    pull={pull}
                    refresh={refresh}
                    busy={disabled}
                    more={() => setTab("Checks")}
                  />
                </>
              )}
              {data.state !== "MERGED" && (
                <Button
                  variant="outline"
                  disabled={disabled}
                  onClick={() =>
                    void submit(
                      "changeState",
                      {
                        ...base,
                        state: data.state === "OPEN" ? "CLOSED" : "OPEN",
                      },
                      refresh,
                    )
                  }
                >
                  {data.state === "OPEN" ? tr("Close") : tr("Reopen")}{" "}
                  {pull ? tr("pull request") : tr("issue")}
                </Button>
              )}
              {data.chats.map((id) => {
                const chat = state?.chats.find(
                  (c) => c.id === id && !c.archived,
                );
                return (
                  chat && (
                    <Button
                      key={id}
                      className="max-w-full"
                      variant="ghost"
                      onClick={() => openChat(id)}
                    >
                      <span className="truncate">
                        {tr("Open chat ·")} {chat.title}
                      </span>
                      <ArrowUpRight />
                    </Button>
                  )
                );
              })}
            </aside>
          </div>
        </TabPanel>
      </div>
    </div>
  );
}
