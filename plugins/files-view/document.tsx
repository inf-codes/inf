import { Button } from "@inf.codes/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@inf.codes/ui/components/dialog";
import { Textarea } from "@inf.codes/ui/components/textarea";
import { errorMessage, useCore } from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";

type FileText = { path: string; content: string; revision: string };
type Preview = { path: string; diff: string };
const normalized = (text: string) => text.replace(/\r\n?/g, "\n");
type Request = {
  workspaceId: string;
  path: string;
  diff: boolean;
  close(): void;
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
    <pre className="m-0 min-h-0 overflow-auto rounded-lg border border-border bg-background py-2 font-mono text-[13px] leading-5">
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

export function DocumentDialog({ workspaceId, path, diff, close }: Request) {
  const { plugin, query } = useCore();
  const [document, setDocument] = useState<FileText | Preview>();
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [review, setReview] = useState<"reload" | "close">();
  const [version, reload] = useState(0);
  const [error, setError] = useState("");
  const file = document && "content" in document ? document : undefined;
  const dirty = file && draft !== normalized(file.content);

  useEffect(() => {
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
  }, [workspaceId, path, diff, query, version]);

  function request(action: "reload" | "close") {
    if (saving) return;
    if (dirty && !review) {
      setReview(action);
      return;
    }
    if (action === "close") return close();
    setReview(undefined);
    setSaved(false);
    setError("");
    setDocument(undefined);
    reload((n) => n + 1);
  }

  async function save() {
    if (!file || !dirty || saving) return;
    setSaving(true);
    setError("");
    try {
      // Textareas normalize line endings to LF. Preserve a file's CRLF convention.
      const crlf =
        file.content.includes("\r\n") && !/(^|[^\r])\n/.test(file.content);
      const result = await plugin<FileText>("inf.files", "write", {
        workspaceId,
        path,
        content: crlf ? draft.replaceAll("\n", "\r\n") : draft,
        expectedRevision: file.revision,
      });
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
    <Dialog
      open
      onOpenChange={(next) => {
        if (next || saving) return;
        if (review) setReview(undefined);
        else request("close");
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={`flex max-h-[85dvh] flex-col gap-3 p-4 sm:max-w-[min(960px,94vw)] ${file ? "h-[80dvh]" : ""}`}
      >
        <DialogTitle className="truncate" title={path}>
          {diff ? "Diff" : "Edit"} · {path}
        </DialogTitle>
        {file && (
          <Textarea
            aria-label="File content"
            className="min-h-24 flex-1 resize-none overflow-auto font-mono leading-5 [field-sizing:fixed]"
            wrap="off"
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="none"
            readOnly={saving}
            value={draft}
            onKeyDown={(event) => {
              if (
                (event.metaKey || event.ctrlKey) &&
                event.key.toLowerCase() === "s"
              ) {
                event.preventDefault();
                if (!review) void save();
              }
            }}
            onChange={(event) => {
              setDraft(event.currentTarget.value);
              setSaved(false);
              setError("");
              setReview(undefined);
            }}
          />
        )}
        {document && "diff" in document && <Diff text={document.diff} />}
        {!document && !error && (
          <p className="text-sm text-muted-foreground">Loading…</p>
        )}
        {error && (
          <p role="alert" className="wrap-anywhere text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="mt-auto flex flex-wrap items-center justify-end gap-2">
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
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => request("close")}
              >
                Close
              </Button>
              {file && (
                <Button disabled={!dirty || saving} onClick={save}>
                  {saving ? "Saving…" : "Save"}
                </Button>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
