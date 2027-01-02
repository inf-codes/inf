import caret from "@iconify-icons/ph/caret-right";
import branchIcon from "@iconify-icons/ph/git-branch";
import gitDiff from "@iconify-icons/ph/git-diff";
import { Button } from "@inf.codes/ui/components/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import {
  type ComposerActions,
  defineView,
  Icon,
  type Selection,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Counts, FileRow, Panel } from "./panel";
import { id, type Review, sessions } from "./session";

export type PaneProps = {
  review: Review;
  panel: NonNullable<Selection["rightPanel"]>;
};
type Composer = Selection &
  ComposerActions & { insertText(text: string): boolean };

function Header({
  review,
  panel,
  statusBar,
}: PaneProps & Pick<Selection, "statusBar">) {
  const { t: tr } = useI18n("ui");
  const { state, error } = useCore();
  const current = useSyncExternalStore(
    review.subscribe,
    review.snapshot,
    review.snapshot,
  );
  const count = error ? undefined : current.status?.files.length;
  const active = panel.active === id;
  const button = useRef<HTMLButtonElement>(null);
  const cursor = state?.cursor;
  const last = useRef<number | undefined>(undefined);
  const warm = () => {
    if (!error && !active) review.prepare();
  };
  useEffect(() => {
    if (error) return;
    const read = () => {
      if (!document.hidden) void review.refresh();
    };
    const timer = setTimeout(
      () => {
        if (last.current === undefined) review.prepare();
        else read();
        last.current = cursor;
      },
      last.current === undefined ? 0 : 360,
    );
    const resume = () => {
      if (!document.hidden) review.prepare();
    };
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [review, cursor, error]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "d" ||
        (!button.current?.getClientRects().length &&
          !button.current?.closest(".workspace-title-menu")) ||
        document.querySelector(
          '[role="menu"],[role="dialog"]:not([data-git-panel])',
        )
      )
        return;
      event.preventDefault();
      panel.show(active ? undefined : id);
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [panel, active]);
  const summary =
    count === undefined
      ? tr("Review Git changes")
      : count === 0
        ? tr("Working tree clean")
        : tr(count === 1 ? "{count} changed file" : "{count} changed files", {
            count,
          });
  const branch = error ? undefined : current.status?.branch;
  return (
    <>
      {statusBar &&
        branch &&
        statusBar.start(
          <Button
            data-status-branch=""
            size="sm"
            variant="ghost"
            title={branch}
            aria-label={tr("Git branch · {name}", { name: branch })}
            className="min-w-0 max-w-[32%] gap-1.5 px-1.5 text-xs font-normal text-muted-foreground"
            onClick={() => panel.show(active ? undefined : id)}
          >
            <Icon glyph={branchIcon} size={14} />
            <bdi dir="ltr" className="truncate">
              {branch}
            </bdi>
          </Button>,
        )}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              ref={button}
              data-summary=""
              type="button"
              aria-label={tr("Open Git changes")}
              aria-description={summary}
              aria-pressed={active}
              aria-keyshortcuts="Meta+d Control+d"
              variant="ghost"
              size="sm"
              className="h-9 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground md:h-7"
              onPointerEnter={warm}
              onFocus={warm}
              onClick={() => panel.show(active ? undefined : id)}
            />
          }
        >
          <Icon glyph={gitDiff} size={16} />
          {current.status && count ? (
            <span className="git-header-counts">
              <Counts files={current.status.files} />
            </span>
          ) : (
            <span className="hidden md:inline">{tr("Changes")}</span>
          )}
          {!!count && (
            <span className="git-file-count rounded-md bg-foreground/10 px-1.5 text-[11px] leading-4 text-foreground tabular-nums max-[380px]:hidden">
              {count}
            </span>
          )}
        </TooltipTrigger>
        <TooltipContent side="bottom">{summary}</TooltipContent>
      </Tooltip>
    </>
  );
}

function Summary({
  review,
  panel,
  insertText,
  renderAction,
}: PaneProps & Pick<Composer, "insertText" | "renderAction">) {
  const { t: tr } = useI18n("ui");
  const { status } = useSyncExternalStore(
    review.subscribe,
    review.snapshot,
    review.snapshot,
  );
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => review.bind(insertText), [review, insertText]);
  const { error } = useCore();
  if (error || !status?.files.length) return null;
  const { files, branch } = status;
  function show(path?: string) {
    review.open({}, path);
    panel.show(id);
    setExpanded(false);
  }
  const controls = (
    <div className="git-actions flex min-w-0 items-center">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-8 pointer-coarse:size-10"
        aria-label={tr("List changed files")}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span className={expanded ? "flex rotate-90" : "flex"}>
          <Icon glyph={caret} size={14} />
        </span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-8 min-w-0 flex-1 justify-start gap-2 px-1 text-xs pointer-coarse:h-10"
        aria-label={tr("Review working tree changes")}
        onPointerEnter={() => review.prepare()}
        onFocus={() => review.prepare()}
        onClick={() => show()}
      >
        <Icon glyph={gitDiff} size={15} />
        <span className="git-summary-count min-w-0 truncate">
          {tr(files.length === 1 ? "{count} file" : "{count} files", {
            count: files.length,
          })}
        </span>
        <span className="git-short-count">{files.length}</span>
        <Counts files={files} />
        <bdi
          dir="ltr"
          className="git-summary-branch ml-auto truncate px-1 font-normal text-muted-foreground"
        >
          {branch ?? tr("Detached HEAD")}
        </bdi>
      </Button>
    </div>
  );
  const details = expanded && (
    <div className="git-list max-h-36 overflow-y-auto overscroll-contain border-t pt-1">
      {files.map((file) => (
        <FileRow
          key={file.path}
          file={file}
          local
          preload={() => review.preload({}, file.path)}
          open={() => show(file.path)}
        />
      ))}
    </div>
  );
  if (renderAction)
    return (
      <>
        {details}
        {renderAction(controls)}
      </>
    );
  return (
    <div className="git-summary rounded-xl border bg-card px-1 py-0.5">
      {controls}
      {details}
    </div>
  );
}

export default defineView((ui) => {
  const get = sessions();
  function usePane(selection: Selection) {
    const core = useCore();
    const panel = selection.rightPanel;
    const review = panel && core.state && get(core.state, selection, core);
    return panel && review ? { review, panel } : undefined;
  }

  ui.slots.add<Selection>(
    "workbench.header.trailing/v1",
    function Toggle(selection) {
      const props = usePane(selection);
      return props ? (
        <Header
          key={props.review.key}
          {...props}
          statusBar={selection.statusBar}
        />
      ) : null;
    },
  );
  ui.slots.add<Composer>("composer.context/v1", function Context(selection) {
    const props = usePane(selection);
    return props ? (
      <Summary
        key={props.review.key}
        {...props}
        renderAction={selection.renderAction}
        insertText={selection.insertText}
      />
    ) : null;
  });
  ui.slots.add<Selection>("workbench.right/v1", function Right(selection) {
    const props = usePane(selection);
    return props?.panel.active === id ? (
      <Panel key={props.review.key} {...props} />
    ) : null;
  });
});
