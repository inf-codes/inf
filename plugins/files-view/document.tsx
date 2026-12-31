import back from "@iconify-icons/ph/arrow-left";
import { Button } from "@inf.codes/ui/components/button";
import { CodeEditor } from "@inf.codes/ui/components/code-editor";
import { errorMessage, Icon, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";

type FileText = { path: string; content: string; revision: string };
type Preview = { path: string; diff: string };
export type Drafts = Map<string, { file: FileText; text: string }>;
const normalized = (text: string) => text.replace(/\r\n?/g, "\n");
type Request = {
  workspaceId: string;
  path: string;
  diff: boolean;
  close(): void;
  drafts: Drafts;
  scope: string;
};

function Diff({ text }: { text: string }) {
  if (!text)
    return (
      <p className="text-sm text-muted-foreground">
        No unstaged changes in this file.
      </p>
    );
  let offset = 0;
  let hunk = false;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return (
    <pre className="m-0 min-h-0 flex-1 overflow-auto bg-background py-2 font-mono text-[13px] leading-5">
      <code className="block min-w-max">
        {lines.map((line) => {
          offset += line.length + 1;
          if (line.startsWith("@@")) hunk = true;
          const style = line.startsWith("@@")
            ? "bg-muted text-muted-foreground"
            : hunk && line.startsWith("+")
              ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
              : hunk && line.startsWith("-")
                ? "bg-red-500/10 text-red-800 dark:text-red-300"
                : hunk
                  ? ""
                  : "text-muted-foreground";
          return (
            <span key={offset} className={`block px-3 ${style}`}>
              {line}
              {"\n"}
            </span>
          );
        })}
      </code>
    </pre>
  );
}

export function DocumentPane({
  workspaceId,
  path,
  diff,
  close,
  drafts,
  scope,
}: Request) {
  const { plugin, query } = useCore();
  const [initial] = useState(() => {
    const saved = drafts.get(scope);
    return !diff && saved?.file.path === path ? saved : undefined;
  });
  const [document, setDocument] = useState<FileText | Preview | undefined>(
    initial?.file,
  );
  const [draft, setDraft] = useState(initial?.text ?? "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [review, setReview] = useState<"reload" | "close">();
  const [version, reload] = useState(0);
  const [error, setError] = useState("");
  const file = document && "content" in document ? document : undefined;
  const dirty = file && draft !== normalized(file.content);

  useEffect(() => {
    if (initial && !version) return;
    let current = true;
    query<FileText | Preview>("plugin.call", {
      plugin: "inf.files",
      method: diff ? "diff" : "read",
      params: { workspaceId, path },
    }).then(
      (result) => {
        if (!current) return;
        setDocument(result);
        if ("content" in result) setDraft(normalized(result.content));
      },
      (reason) => {
        if (current) setError(errorMessage(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [workspaceId, path, diff, query, version, initial]);

  function request(action: "reload" | "close") {
    if (saving) return;
    if (dirty && review !== action) {
      setReview(action);
      return;
    }
    drafts.delete(scope);
    if (action === "close") return close();
    setReview(undefined);
    setSaved(false);
    setError("");
    setDocument(undefined);
    reload((n) => n + 1);
  }

  async function save() {
    if (!file || !dirty || saving || review) return;
    const pending = drafts.get(scope);
    setSaving(true);
    setError("");
    try {
      // The editor model uses LF. Preserve a file's CRLF convention.
      const crlf =
        file.content.includes("\r\n") && !/(^|[^\r])\n/.test(file.content);
      const result = await plugin<FileText>("inf.files", "write", {
        workspaceId,
        path,
        content: crlf ? draft.replaceAll("\n", "\r\n") : draft,
        expectedRevision: file.revision,
      });
      if (drafts.get(scope) === pending) drafts.delete(scope);
      setDocument(result);
      setDraft(normalized(result.content));
      setSaved(true);
    } catch (reason) {
      // Keep the draft and its original revision on a conflict. Reload is explicit.
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-label={(diff ? "Diff · " : "Edit · ") + path}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      <div className="flex min-h-10 items-center gap-2 border-b px-2">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close file"
          title="Back to files"
          disabled={saving}
          onClick={() => request("close")}
        >
          <Icon glyph={back} size={16} />
        </Button>
        <span
          dir="rtl"
          className="min-w-0 truncate text-left font-mono text-xs"
          title={path}
        >
          <bdi dir="ltr">{path}</bdi>
        </span>
        {dirty && (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-brand"
          />
        )}
        {diff && (
          <span className="ms-auto text-xs text-muted-foreground">Diff</span>
        )}
      </div>
      {file && (
        <div className="min-h-0 min-w-0 flex-1">
          {CodeEditor ? (
            <CodeEditor
              path={path}
              value={draft}
              readOnly={saving}
              onSave={() => void save()}
              onChange={(text) => {
                if (text === normalized(file.content)) drafts.delete(scope);
                else drafts.set(scope, { file, text });
                setDraft(text);
                setSaved(false);
                setError("");
                setReview(undefined);
              }}
            />
          ) : (
            <p className="p-3 text-sm text-muted-foreground">
              Update the app to edit files with Monaco.
            </p>
          )}
        </div>
      )}
      {document && "diff" in document && <Diff text={document.diff} />}
      {!document && !error && (
        <p className="text-sm text-muted-foreground">Loading…</p>
      )}
      {error && (
        <p
          role="alert"
          className="max-h-28 overflow-y-auto wrap-anywhere px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      <div className="mt-auto flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-2">
        {review ? (
          <>
            <p className="mr-auto text-sm">Discard unsaved changes?</p>
            <Button variant="outline" onClick={() => setReview(undefined)}>
              Keep editing
            </Button>
            <Button variant="destructive" onClick={() => request(review)}>
              {review === "close" ? "Discard changes" : "Discard and reload"}
            </Button>
          </>
        ) : (
          <>
            {file && (
              <span
                role="status"
                className="mr-auto text-xs text-muted-foreground"
              >
                {saved ? "Saved" : dirty ? "Unsaved" : "UTF-8"}
              </span>
            )}
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => request("reload")}
            >
              Reload
            </Button>

            {file && (
              <Button disabled={!dirty || saving} onClick={save}>
                {saving ? "Saving…" : "Save"}
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
