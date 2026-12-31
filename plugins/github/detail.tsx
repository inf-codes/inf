import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import { ArrowUpRight, RefreshCw, X } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { NativeSelect } from "@inf.codes/ui/components/native-select";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { useCore } from "@inf.codes/ui-runtime";
import { useId, useRef, useState } from "react";
import {
  type ChangedFile,
  type Choice,
  type Detail,
  type Field,
  link,
  type Note,
  type Page,
  type Reference,
  type Targets,
} from "./model";
import { Feedback, useAction, usePage, useRead } from "./session";

type Props = { target: Reference; openChat: (id: string) => void };

function Agent({
  target,
  data,
  openChat,
  close,
}: Props & { data: Detail; close: () => void }) {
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
  const workspace = workspaces.find(
    (w) => w.id === (picked ?? previous?.workspaceId),
  );
  const provider = providers.find(
    (p) => p.id === (chosen ?? previous?.providerId),
  );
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
        operationId: attempt.current.id,
      },
      ({ chatId }) => openChat(chatId),
    );
  };
  return (
    <section className="github-box">
      <h3 className="font-semibold">
        {data.pull ? "Review pull request" : "Work on issue"} · {target.repo}#
        {target.number}
      </h3>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={label}>Workspace for {target.repo}</Label>
          <NativeSelect
            className="w-full min-w-0"
            id={label}
            disabled={busy}
            value={workspace?.id ?? ""}
            onChange={(e) => pick(e.target.value)}
          >
            <option value="">Choose workspace</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.path}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={`${label}-agent`}>Agent</Label>
          <NativeSelect
            className="w-full min-w-0"
            id={`${label}-agent`}
            disabled={busy}
            value={provider?.id ?? ""}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">Choose agent</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      {!workspaces.length ? (
        <p>Open the repository as a workspace on this computer first.</p>
      ) : !providers.length ? (
        <p>Enable and configure an agent in Settings first.</p>
      ) : (
        <p className="text-muted-foreground">
          {data.pull ? "Start a read-only review" : "Allow local changes"}
          {workspace && (
            <>
              {" "}
              in{" "}
              <code className="select-text text-foreground">
                {workspace.path}
              </code>
            </>
          )}
          . A new chat will send the title, link and description to{" "}
          {provider?.name ?? "the selected agent"}. Usage may incur charges.
        </p>
      )}
      {notice}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={close}>
          Cancel
        </Button>
        <Button onClick={confirm} disabled={!workspace || !provider || busy}>
          {busy ? "Starting…" : "Confirm and start"}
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
          <p className="text-muted-foreground">No more matches on this page.</p>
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
  const [editing, edit] = useState<Field>();
  return (
    <section className="grid gap-3">
      {(["assignees", "labels"] as const).map((field) => (
        <div key={field} className="grid min-w-0 gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="min-w-20 font-medium capitalize">{field}</h3>
            {data[field].length === 0 && (
              <span className="text-muted-foreground">None</span>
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
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              aria-expanded={editing === field}
              onClick={() => edit(editing === field ? undefined : field)}
            >
              {editing === field ? "Done" : `Edit ${field}`}
            </Button>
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
            <span className="shrink-0 tabular-nums">
              +{file.additions} −{file.deletions}
            </span>
          </li>
        ))}
      </ul>
      {!data?.nodes.length && data && <p>No files changed.</p>}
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
              {new Date(note.createdAt).toLocaleString()}
            </time>
          </div>
          {note.body && (
            <p className="select-text whitespace-pre-wrap">{note.body}</p>
          )}
        </article>
      ))}
      {data && !data.nodes.length && (
        <p className="text-muted-foreground">No {section} yet.</p>
      )}
      {footer}
    </>
  );
}

function Discussion({
  target,
  itemId,
  count,
  refresh,
  stamp,
}: {
  target: Reference;
  itemId: string;
  count: number;
  refresh: () => void;
  stamp: number;
}) {
  const [section, select] = useState<"comments" | "reviews" | "files">(
    "comments",
  );
  const [draft, write] = useState("");
  const { busy, submit, notice } = useAction();
  const label = useId();
  return (
    <>
      <div className="flex flex-wrap gap-1 border-t pt-3">
        {(["comments", "reviews", "files"] as const).map(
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
                {name === "comments" && ` (${count})`}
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
            Write a comment
          </Label>
          <Textarea
            id={label}
            value={draft}
            required
            disabled={busy}
            maxLength={14000}
            placeholder="Write a comment"
            onChange={(e) => write(e.target.value)}
          />
          {notice}
          <Button
            className="justify-self-end"
            type="submit"
            disabled={busy || !draft.trim()}
          >
            {busy ? "Posting…" : "Comment"}
          </Button>
        </form>
      )}
      {section === "files" ? (
        <Files key={stamp} target={target} />
      ) : (
        <Timeline
          key={`${section}-${stamp}`}
          target={target}
          section={section}
        />
      )}
    </>
  );
}

export function DetailView({ target, openChat }: Props) {
  const { data, loading, error, refresh } = useRead<Detail>("detail", target);
  const { state } = useCore();
  const { busy, submit, notice } = useAction();
  const [launch, show] = useState(false);
  const [stamp, reload] = useState(0);
  const update = () => {
    refresh();
    reload((n) => n + 1);
  };
  if (!data) return <Feedback loading={loading} error={error} retry={update} />;
  const { pull } = data;
  const disabled = busy || loading || !!error;
  const base = { ...target, itemId: data.id };
  return (
    <>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <a
          className="inline-flex min-w-0 items-center gap-1 font-medium hover:underline"
          href={link(target)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {target.repo}#{target.number}
          <ArrowUpRight className="size-4 shrink-0" />
        </a>
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label="Refresh"
          disabled={busy || loading}
          onClick={update}
        >
          <RefreshCw />
        </Button>
      </div>
      <div className="grid gap-2">
        <h2 className="select-text text-xl font-semibold">{data.title}</h2>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant={data.state === "OPEN" ? "default" : "outline"}>
            {data.state}
          </Badge>
          {pull?.isDraft && <Badge variant="secondary">Draft</Badge>}
          <span>
            {data.author} · Updated {new Date(data.updatedAt).toLocaleString()}
          </span>
        </div>
      </div>
      {pull && (
        <div className="grid gap-1 text-sm">
          <code className="select-text">
            {pull.headRefName} → {pull.baseRefName}
          </code>
          <span>
            {pull.changedFiles} files · +{pull.additions} −{pull.deletions}
          </span>
          <span className="text-xs text-muted-foreground">
            {(pull.reviewDecision ?? "No decision").replaceAll("_", " ")} ·
            Mergeability: {pull.mergeable.toLowerCase()}
          </span>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={disabled}
          aria-expanded={launch}
          onClick={() => show(!launch)}
        >
          {pull ? "Review with agent" : "Send agent"}
        </Button>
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
            {data.state === "OPEN" ? "Close" : "Reopen"}{" "}
            {pull ? "pull request" : "issue"}
          </Button>
        )}
        {data.chats.map((id) => {
          const chat = state?.chats.find((c) => c.id === id && !c.archived);
          return (
            chat && (
              <Button
                key={id}
                className="max-w-full"
                variant="ghost"
                onClick={() => openChat(id)}
              >
                <span className="truncate">Open chat · {chat.title}</span>
                <ArrowUpRight />
              </Button>
            )
          );
        })}
      </div>
      {launch && (
        <Agent
          target={target}
          data={data}
          openChat={openChat}
          close={() => show(false)}
        />
      )}
      {notice}
      <Feedback loading={loading} error={error} retry={update} />
      <Metadata
        data={data}
        repo={target.repo}
        disabled={disabled}
        change={(field, choiceId, action) =>
          void submit("edit", { ...base, field, choiceId, action }, refresh)
        }
      />
      <article className="github-box">
        <h3 className="font-medium">Description</h3>
        <p className="select-text whitespace-pre-wrap">
          {data.body || "No description provided."}
        </p>
      </article>
      <Discussion
        target={target}
        itemId={data.id}
        count={data.commentCount}
        stamp={stamp}
        refresh={update}
      />
    </>
  );
}
