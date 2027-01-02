import reload from "@iconify-icons/ph/arrows-clockwise";
import check from "@iconify-icons/ph/check-circle";
import funnel from "@iconify-icons/ph/funnel";
import branch from "@iconify-icons/ph/git-branch";
import close from "@iconify-icons/ph/x";
import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import { Checkbox } from "@inf.codes/ui/components/checkbox";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@inf.codes/ui/components/sheet";
import { Icon, useCore, useI18n } from "@inf.codes/ui-runtime";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type Change,
  type History,
  type Status,
  type Target,
  targetFromKey,
  targetKey,
} from "./contract";
import { Diff } from "./diff";
import {
  changeKind,
  fileType,
  filtered,
  noFilters,
  statusLabel,
  tally,
} from "./review";
import type { Review } from "./session";
import type { PaneProps } from "./ui";
import { useRead } from "./use-read";

export function Counts({ files }: { files: Change[] }) {
  const { t: tr } = useI18n("ui");
  const { added, removed, counted, total } = tally(files);
  if (!counted) return null;
  const partial = counted < total;
  return (
    <span
      className="git-counts inline-flex shrink-0 gap-1 font-mono text-xs tabular-nums"
      title={
        partial
          ? tr("Line counts available for {counted} of {total} files", {
              counted,
              total,
            })
          : tr("Lines added and removed")
      }
    >
      <span className="git-additions">+{added}</span>
      <span className="text-danger">−{removed}</span>
      {partial && (
        <span className="git-partial text-muted-foreground">
          ({counted}/{total})
        </span>
      )}
    </span>
  );
}

export function FileRow({
  file,
  local,
  viewed,
  preload,
  open,
}: {
  file: Change;
  local: boolean;
  viewed?: boolean;
  preload?(): void;
  open(): void;
}) {
  const { t: tr } = useI18n("ui");
  const label = statusLabel(file.status, local)
    .split(" · ")
    .map((part) => tr(part))
    .join(" · ");
  const kind = changeKind(file.status);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cancel = useCallback(() => clearTimeout(timer.current), []);
  useEffect(() => cancel, [cancel]);
  return (
    <Button
      type="button"
      variant="ghost"
      className="git-file-row h-9 w-full min-w-0 justify-start gap-2 border-0 font-normal pointer-coarse:min-h-11"
      title={`${file.path} · ${label}`}
      aria-label={`Diff ${file.path}`}
      aria-description={viewed ? `${label} · ${tr("Viewed")}` : label}
      onPointerEnter={(event) => {
        if (preload && event.pointerType !== "touch") {
          cancel();
          timer.current = setTimeout(preload, 140);
        }
      }}
      onPointerLeave={cancel}
      onFocus={() => {
        cancel();
        preload?.();
      }}
      onClick={() => {
        cancel();
        preload?.();
        open();
      }}
    >
      {viewed && (
        <span className="git-additions flex" title={tr("Viewed")}>
          <Icon glyph={check} size={16} />
        </span>
      )}
      <span dir="rtl" className="min-w-0 flex-1 truncate text-left">
        <bdi dir="ltr">{file.path}</bdi>
      </span>
      <Counts files={[file]} />
      <Badge
        variant="outline"
        className={`max-w-[35%] truncate text-[11px] font-normal ${kind === "Deleted" || kind === "Conflict" ? "text-danger" : kind === "New" || kind === "Added" ? "git-additions" : "text-muted-foreground"}`}
      >
        {label}
      </Badge>
    </Button>
  );
}

function TargetPicker({
  review,
  target,
  history,
  current,
}: {
  review: Review;
  target: Target;
  history?: History;
  current?: string | null;
}) {
  const { t: tr } = useI18n("ui");
  const branches = history?.branches.filter((item) => item !== current) ?? [];
  const commits = history?.commits ?? [];
  const key = targetKey(target);
  return (
    <NativeSelect
      className="min-w-0 flex-1 [&_select]:truncate"
      aria-label={tr("Compare changes")}
      value={key}
      onChange={(event) => review.open(targetFromKey(event.target.value))}
    >
      <NativeSelectOption value="local">
        {tr("Uncommitted changes")}
      </NativeSelectOption>
      {target.base && !branches.includes(target.base) && (
        <NativeSelectOption value={key}>
          {target.base}...HEAD
        </NativeSelectOption>
      )}
      {target.commit &&
        !commits.some((commit) => commit.id === target.commit) && (
          <NativeSelectOption value={key}>
            {target.commit.slice(0, 10)}
          </NativeSelectOption>
        )}
      {!!branches.length && (
        <NativeSelectOptGroup label={tr("Since merge base")}>
          {branches.map((base) => (
            <NativeSelectOption key={base} value={targetKey({ base })}>
              {base}...HEAD
            </NativeSelectOption>
          ))}
        </NativeSelectOptGroup>
      )}
      {!!commits.length && (
        <NativeSelectOptGroup label={tr("Commit history")}>
          {commits.map(({ id, subject }) => (
            <NativeSelectOption key={id} value={targetKey({ commit: id })}>
              {id.slice(0, 8)} · {subject}
            </NativeSelectOption>
          ))}
        </NativeSelectOptGroup>
      )}
    </NativeSelect>
  );
}

function Filters({
  files,
  filters,
  set,
}: {
  files: Change[];
  filters: typeof noFilters;
  set(filters: typeof noFilters): void;
}) {
  const { t: tr } = useI18n("ui");
  const extensions = [
    ...new Set(files.map((file) => fileType(file.path))),
  ].sort();
  const kinds = [
    ...new Set(files.map((file) => changeKind(file.status))),
  ].sort();
  const active = !!(
    filters.extension ||
    filters.kind ||
    filters.hideDeleted ||
    filters.hideViewed
  );
  return (
    <div className="flex items-center gap-2">
      <Input
        type="search"
        aria-label={tr("Filter changed files")}
        placeholder={tr("Filter by path")}
        title={tr(
          "Separate paths with commas. Prefix a term with ! to exclude it.",
        )}
        className="h-8 min-w-0 flex-1 max-[721px]:text-base"
        value={filters.query}
        onChange={(event) => set({ ...filters, query: event.target.value })}
      />
      <Popover>
        <PopoverTrigger
          render={
            <Button
              type="button"
              size="icon"
              aria-label={tr("File filters")}
              variant={active ? "secondary" : "ghost"}
            />
          }
        >
          <Icon glyph={funnel} />
        </PopoverTrigger>
        <PopoverContent align="end" className="max-w-[90vw] gap-3 p-3">
          <PopoverTitle>{tr("File filters")}</PopoverTitle>
          <p className="text-xs text-muted-foreground">
            {tr("Use commas for multiple paths and ! to exclude a path.")}
          </p>
          <NativeSelect
            aria-label={tr("File type")}
            className="w-full"
            value={filters.extension}
            onChange={(event) =>
              set({ ...filters, extension: event.target.value })
            }
          >
            <NativeSelectOption value="">
              {tr("All file types")}
            </NativeSelectOption>
            {extensions.map((item) => (
              <NativeSelectOption key={item} value={item}>
                {item}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label={tr("Change type")}
            className="w-full"
            value={filters.kind}
            onChange={(event) => set({ ...filters, kind: event.target.value })}
          >
            <NativeSelectOption value="">
              {tr("All change types")}
            </NativeSelectOption>
            {kinds.map((item) => (
              <NativeSelectOption key={item} value={item}>
                {tr(item)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Label className="py-1 font-normal">
            <Checkbox
              aria-label={tr("Hide deleted")}
              checked={filters.hideDeleted}
              onCheckedChange={(value) =>
                set({ ...filters, hideDeleted: value })
              }
            />{" "}
            {tr("Hide deleted")}
          </Label>
          <Label className="py-1 font-normal">
            <Checkbox
              aria-label={tr("Hide viewed")}
              checked={filters.hideViewed}
              onCheckedChange={(value) =>
                set({ ...filters, hideViewed: value })
              }
            />{" "}
            {tr("Hide viewed")}
          </Label>
          <Button
            type="button"
            variant="outline"
            onClick={() => set(noFilters)}
          >
            {tr("Clear filters")}
          </Button>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function Changes({
  review,
  target,
  files,
  filters,
  set,
}: {
  review: Review;
  target: Target;
  files: Change[];
  filters: typeof noFilters;
  set(filters: typeof noFilters): void;
}) {
  const { t: tr } = useI18n("ui");
  const [verified, verify] = useState<{
    files: Change[];
    paths: Set<string>;
  }>();
  useEffect(() => {
    let live = true;
    const paths = new Set<string>();
    // Status has no file revision. Check only previously reviewed paths, one
    // at a time, sending the small fingerprint instead of the patch to mobile.
    async function read() {
      for (const file of files) {
        if (!live || document.hidden) break;
        if (!file.saved) continue;
        try {
          const { revision } = await review.check(target, file.path);
          if (live && revision === file.saved) {
            paths.add(file.path);
            verify({ files, paths: new Set(paths) });
          }
        } catch {
          // A failed or restricted read must never hide an unverified file.
        }
      }
    }
    void read();
    return () => {
      live = false;
    };
  }, [files, review, target]);
  const viewed = verified?.files === files ? verified.paths : new Set<string>();
  const visible = filtered(files, filters, viewed);
  const local = targetKey(target) === "local";
  if (!files.length)
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        {local
          ? tr("Working tree clean")
          : tr("No files changed in this comparison.")}
      </p>
    );
  return (
    <>
      <div className="git-panel-controls flex flex-col gap-2 border-b">
        <Filters files={files} filters={filters} set={set} />
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            {visible.length !== files.length &&
              tr("{shown} of ", { shown: visible.length })}
            {tr(files.length === 1 ? "{count} file" : "{count} files", {
              count: files.length,
            })}
          </span>
          <Counts files={visible} />
          <span className="ml-auto">
            {viewed.size} {tr("viewed")}
          </span>
        </div>
      </div>
      <div className="git-file-list min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {visible.map((file) => (
          <FileRow
            key={file.path}
            file={file}
            viewed={viewed.has(file.path)}
            local={local}
            preload={() => review.preload(target, file.path)}
            open={() => review.open(target, file.path)}
          />
        ))}
        {!visible.length && (
          <div className="flex flex-col items-start gap-2 p-2 text-sm text-muted-foreground">
            {tr("No files match these filters.")}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => set(noFilters)}
            >
              {tr("Clear filters")}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

function Body({
  review,
  panel,
  target,
  path,
  version,
  status,
}: PaneProps & {
  target: Target;
  path?: string;
  version: number;
  status?: Status;
}) {
  const { t: tr } = useI18n("ui");
  const [filters, set] = useState(noFilters);
  const local = targetKey(target) === "local";
  const get = useCallback(() => review.status(target), [review, target]);
  const compared = useRead(local ? undefined : get, version);
  const current = local ? status : compared.data;
  if (compared.error)
    return (
      <p role="alert" className="wrap-anywhere p-3 text-destructive">
        {compared.error}
      </p>
    );
  if (!current)
    return (
      <p className="p-3 text-muted-foreground">{tr("Loading changes…")}</p>
    );
  const file = current.files.find((file) => file.path === path);
  if (file)
    return (
      <Diff
        key={file.path}
        review={review}
        panel={panel}
        file={file}
        target={target}
        version={version}
      />
    );
  return (
    <Changes
      files={current.files}
      review={review}
      target={target}
      filters={filters}
      set={set}
    />
  );
}

export function Panel({ review, panel }: PaneProps) {
  const { t: tr } = useI18n("ui");
  const { error: connection } = useCore();
  const state = useSyncExternalStore(
    review.subscribe,
    review.snapshot,
    review.snapshot,
  );
  const {
    target,
    path,
    status,
    error,
    version,
    refreshing,
    history,
    historyError,
  } = state;
  useEffect(() => {
    if (!connection) review.prepare();
  }, [review, connection]);
  const content = (
    <>
      {panel.header?.(tr("Close Git changes"))}
      <header className="git-panel-heading flex min-w-0 shrink-0 items-center gap-2 border-b bg-sidebar">
        <div className="min-w-0 flex-1">
          {(!panel.header || !status) && (
            <h2 className="font-medium">{tr("Changes")}</h2>
          )}
          {status && (
            <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <Icon glyph={branch} size={14} />
              <bdi
                dir="ltr"
                className="truncate"
                title={status.branch ?? tr("Detached HEAD")}
              >
                {status.branch ?? tr("Detached HEAD")}
              </bdi>
            </span>
          )}
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          title={tr("Refresh Git changes")}
          aria-label={tr("Refresh Git changes")}
          disabled={refreshing || !!connection}
          onClick={() => review.prepare(true)}
        >
          <Icon glyph={reload} />
        </Button>
        {!panel.header && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            title={tr("Close Git changes")}
            aria-label={tr("Close Git changes")}
            onClick={() => panel.show()}
          >
            <Icon glyph={close} />
          </Button>
        )}
      </header>
      <div className="git-panel-controls flex items-center gap-2 border-b">
        <TargetPicker
          review={review}
          current={status?.branch}
          target={target}
          history={history}
        />
      </div>
      {historyError && !error && (
        <p role="alert" className="px-3 py-1 text-xs text-destructive">
          {tr("History unavailable.")} {historyError}
        </p>
      )}
      {connection || (error && targetKey(target) === "local") ? (
        <p role="alert" className="wrap-anywhere p-3 text-sm text-destructive">
          {connection ?? error}
        </p>
      ) : (
        <Body
          key={targetKey(target)}
          review={review}
          panel={panel}
          version={version}
          status={status}
          target={target}
          path={path}
        />
      )}
    </>
  );
  return panel.compact ? (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) panel.show();
      }}
    >
      <SheetContent
        data-git-panel=""
        style={panel.sheet?.style}
        side="right"
        showCloseButton={false}
        className="gap-0 overflow-hidden bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] data-[side=right]:w-full data-[side=right]:sm:max-w-[min(90%,40rem)]"
      >
        {panel.sheet?.divider}
        <SheetTitle className="sr-only">{tr("Git changes")}</SheetTitle>
        {content}
      </SheetContent>
    </Sheet>
  ) : (
    <aside
      aria-label={tr("Git changes")}
      className="flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden border-s bg-background"
    >
      {content}
    </aside>
  );
}
