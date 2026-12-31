import back from "@iconify-icons/ph/arrow-left";
import refresh from "@iconify-icons/ph/arrows-clockwise";
import { FileDiff } from "@inf.codes/ui/agents/file-diff";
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

function Diff({ text, path }: { text: string; path: string }) {
  if (!text) {
    return (
      <p className="p-3 text-sm text-muted-foreground">
        No changes in this file.
      </p>
    );
  }
  // The pane already labels the file. Keep the Git preamble for copying
  // and for mode-only patches that don't have any hunks.
  const firstHunk = text.search(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m);
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto px-3 pb-2 [container-type:size] [&_[data-slot=file-diff-viewport]]:max-h-[max(4rem,calc(100cqh-3rem))]!">
      <FileDiff
        file={path}
        patch={firstHunk > 0 ? text.slice(firstHunk) : text}
        copyText={text}
        status="complete"
        labels={{ applied: "Working tree changes" }}
        defaultOpen
        className="min-w-0 [&_[role=region]>div]:pl-0"
      />
    </div>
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
    if (!diff) drafts.delete(scope);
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
        {diff ? (
          <span className="text-xs text-muted-foreground">Back to changes</span>
        ) : (
          <span
            dir="rtl"
            className="min-w-0 truncate text-left font-mono text-xs"
            title={path}
          >
            <bdi dir="ltr">{path}</bdi>
          </span>
        )}
        {dirty && (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-brand"
          />
        )}
        {diff && (
          <Button
            className="ml-auto"
            size="icon-sm"
            variant="ghost"
            aria-label="Reload diff"
            title="Reload diff"
            onClick={() => request("reload")}
          >
            <Icon glyph={refresh} />
          </Button>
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
      {document && "diff" in document && (
        <Diff path={path} text={document.diff} />
      )}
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
      {!diff && (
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
      )}
    </section>
  );
}
