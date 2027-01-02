import back from "@iconify-icons/ph/arrow-left";
import copy from "@iconify-icons/ph/copy";
import { parseDiff } from "@inf.codes/ui/agents/file-diff";
import { Button } from "@inf.codes/ui/components/button";
import { Checkbox } from "@inf.codes/ui/components/checkbox";
import { Label } from "@inf.codes/ui/components/label";
import { errorMessage, Icon, useI18n } from "@inf.codes/ui-runtime";
import { useCallback, useMemo, useRef, useState } from "react";
import type { Change, Patch, Target } from "./contract";
import { excerpt, ignoreWhitespace, lineLabel, selectLine } from "./review";
import type { PaneProps } from "./ui";
import { useRead } from "./use-read";

type FileProps = PaneProps & { file: Change; target: Target };

function Preview({
  review,
  panel,
  target,
  file,
  patch,
}: FileProps & { patch: Patch }) {
  const { t: tr } = useI18n("ui");
  const [whitespace, hide] = useState(false);
  const [selected, select] = useState(new Set<string>());
  const anchor = useRef<string | undefined>(undefined);
  const [notice, notify] = useState("");
  const [error, fail] = useState("");
  const [saving, save] = useState(false);
  const viewed = file.saved === patch.revision;
  const parsed = useMemo(() => {
    // Omit the redundant Git preamble unless it is the entire change.
    const first = patch.diff.search(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m);
    return parseDiff(first > 0 ? patch.diff.slice(first) : patch.diff);
  }, [patch.diff]);
  const rows = useMemo(() => {
    const lines = parsed.sections.flatMap((section) => section.lines);
    return whitespace ? ignoreWhitespace(lines) : lines;
  }, [parsed, whitespace]);

  function clear() {
    anchor.current = undefined;
    select(new Set());
    fail("");
    notify("");
  }

  async function mark(value: boolean) {
    save(true);
    fail("");
    notify("");
    try {
      await review.mark(target, file.path, patch.revision, value);
    } catch (reason) {
      fail(errorMessage(reason));
    } finally {
      save(false);
    }
  }

  function add() {
    const text = excerpt(file.path, target, rows, selected);
    if (!review.add(text)) {
      fail(
        "Could not add these lines. Check that the composer is available and the draft fits within 4,096 characters.",
      );
      return;
    }
    clear();
    if (panel.compact) panel.show();
    else notify("Added to the draft.");
  }

  async function copyPatch() {
    fail("");
    notify("");
    try {
      await navigator.clipboard.writeText(patch.diff);
      notify("Diff copied.");
    } catch {
      fail("Could not copy the diff.");
    }
  }

  if (!patch.diff)
    return (
      <p className="p-3 text-sm text-muted-foreground">
        {tr("No changes in this file.")}
      </p>
    );
  const selectable = rows.some((row) => !row.metadata);
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b px-3 py-1 text-xs">
        <span className="flex gap-1 font-mono">
          <span className="text-emerald-700 dark:text-emerald-300">
            +{parsed.additions}
          </span>
          <span className="text-destructive">−{parsed.deletions}</span>
        </span>
        <Label className="min-h-8 text-xs font-normal">
          <Checkbox
            aria-label={tr("Viewed")}
            checked={viewed}
            disabled={saving}
            onCheckedChange={(value) => void mark(value)}
          />{" "}
          {tr("Viewed")}
        </Label>
        {selectable && (
          <Label className="min-h-8 text-xs font-normal">
            <Checkbox
              aria-label={tr("Ignore whitespace")}
              checked={whitespace}
              onCheckedChange={(value) => {
                clear();
                hide(value);
              }}
            />{" "}
            {tr("Ignore whitespace")}
          </Label>
        )}
        <Button
          type="button"
          className="ml-auto"
          variant="ghost"
          size="icon-sm"
          aria-label={tr("Copy diff")}
          title={tr("Copy diff")}
          onClick={copyPatch}
        >
          <Icon glyph={copy} size={16} />
        </Button>
      </div>
      <div
        className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain font-mono text-xs leading-5"
        dir="ltr"
      >
        {parsed.plain !== undefined ? (
          <pre className="w-max min-w-full select-text p-3">{parsed.plain}</pre>
        ) : (
          <div className="w-max min-w-full">
            {rows.map((line) => {
              if (line.metadata)
                return (
                  <div
                    key={line.id}
                    className="select-text whitespace-pre bg-muted/50 px-3 py-1 text-muted-foreground"
                  >
                    {line.content}
                  </div>
                );
              const active = selected.has(line.id);
              const added = line.type === "added";
              const removed = line.type === "removed";
              return (
                <div
                  key={line.id}
                  data-change={line.type}
                  data-picked={active}
                  className="flex min-h-6 items-stretch data-[change=added]:bg-emerald-500/10 data-[change=removed]:bg-red-500/10 data-[picked=true]:bg-primary/15 data-[picked=true]:shadow-[inset_3px_0_0_var(--primary)] pointer-coarse:min-h-9"
                >
                  <button
                    type="button"
                    className="grid shrink-0 cursor-pointer select-none grid-cols-[5ch_5ch] items-center gap-1 pr-1 text-right text-muted-foreground tabular-nums hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-primary/15 aria-pressed:text-foreground"
                    aria-pressed={active}
                    aria-label={`Select ${lineLabel(line)}`}
                    title={tr("Select line. Shift-click to select a range.")}
                    onClick={(event) => {
                      fail("");
                      notify("");
                      select(
                        selectLine(
                          rows,
                          selected,
                          line.id,
                          event.shiftKey ? anchor.current : undefined,
                        ),
                      );
                      anchor.current = line.id;
                    }}
                  >
                    <span>{line.oldLine}</span>
                    <span>{line.newLine}</span>
                  </button>
                  <span
                    className={`w-5 shrink-0 select-none self-center text-center font-medium ${added ? "text-emerald-700 dark:text-emerald-300" : "text-destructive"}`}
                  >
                    {added ? "+" : removed ? "−" : ""}
                  </span>
                  <span className="select-text self-center whitespace-pre pr-3">
                    {line.content}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {error && (
        <p
          role="alert"
          className="wrap-anywhere px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-t px-3 py-2">
        <p role="status" className="mr-auto text-xs text-muted-foreground">
          {notice ||
            (selected.size
              ? `${selected.size} selected`
              : parsed.plain !== undefined
                ? tr("Large patch shown as plain text.")
                : selectable
                  ? tr("Select line numbers to add to chat.")
                  : tr("No selectable lines."))}
        </p>
        {!!selected.size && (
          <>
            <Button type="button" size="sm" variant="ghost" onClick={clear}>
              {tr("Clear")}
            </Button>
            <Button type="button" size="sm" onClick={add}>
              {tr("Add to chat")}
            </Button>
          </>
        )}
      </div>
    </>
  );
}

export function Diff({ version, ...props }: FileProps & { version: number }) {
  const { t: tr } = useI18n("ui");
  const { review, target, file } = props;
  const { path } = file;
  const load = useCallback(
    () => review.patch(target, path),
    [review, target, path],
  );
  const result = useRead(load, version);
  const patch = result.data ?? review.peek(target, path);
  return (
    <section
      aria-label={`Diff · ${path}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="workspace-path flex min-h-10 shrink-0 items-center gap-2 border-b px-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={tr("Close file")}
          title={tr("Back to changes")}
          onClick={() => review.open(target)}
        >
          <Icon glyph={back} size={16} />
        </Button>
        <span
          dir="rtl"
          title={path}
          className="min-w-0 truncate text-left font-mono text-xs"
        >
          <bdi dir="ltr">{path}</bdi>
        </span>
      </div>
      {result.error ? (
        <p role="alert" className="wrap-anywhere p-3 text-sm text-destructive">
          {result.error}
        </p>
      ) : patch ? (
        <Preview key={patch.revision} patch={patch} {...props} />
      ) : (
        <p className="p-3 text-muted-foreground">{tr("Loading diff…")}</p>
      )}
    </section>
  );
}
