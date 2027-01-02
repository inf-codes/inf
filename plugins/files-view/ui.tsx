import up from "@iconify-icons/ph/arrow-up";
import refresh from "@iconify-icons/ph/arrows-clockwise";
import file from "@iconify-icons/ph/file-text";
import folder from "@iconify-icons/ph/folder-simple";
import branchIcon from "@iconify-icons/ph/git-branch";
import sidebar from "@iconify-icons/ph/sidebar-simple";
import closeIcon from "@iconify-icons/ph/x";
import { Button } from "@inf.codes/ui/components/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@inf.codes/ui/components/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import {
  defineView,
  errorMessage,
  Icon,
  type Selection,
  useCore,
  useI18n,
  type Workspace,
} from "@inf.codes/ui-runtime";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { DocumentPane, type Drafts } from "./document";
import { fileMetadata } from "./metadata";

const id = "inf.files-view";
type Locations = Map<string, { path?: string; directory: string }>;

type Read<T> = {
  key: string;
  peek(): T | undefined;
  load(refresh: boolean): Promise<T>;
};

function useMetadata<T>(
  read: Read<T> | undefined,
  returning: boolean,
  cursor?: number,
) {
  const key = read?.key;
  const [result, setResult] = useState<{
    key: string;
    data?: T;
    error?: string;
  }>();
  const [version, setVersion] = useState(0);
  const revalidate = useRef(returning);
  const load = useEffectEvent(() => read?.load(revalidate.current));
  useEffect(() => {
    if (!key) return;
    let active = true;
    // The first open can reuse the preload. On navigation and explicit
    // refresh, show the cached rows immediately and verify them in parallel.
    load()?.then(
      (data) => {
        if (active) setResult({ key, data });
      },
      (error) => {
        if (active) setResult({ key, error: errorMessage(error) });
      },
    );
    revalidate.current = true;
    const focus = () => setVersion((v) => v + 1);
    window.addEventListener("focus", focus);
    return () => {
      active = false;
      window.removeEventListener("focus", focus);
    };
  }, [key, version]);
  // Wait for a quiet moment during streaming. Cursor changes must never
  // cancel an initial load or delay user-initiated navigation.
  const previous = useRef({ key, cursor });
  useEffect(() => {
    const last = previous.current;
    previous.current = { key, cursor };
    if (!key || key !== last.key || last.cursor === cursor) return;
    const timer = setTimeout(() => setVersion((v) => v + 1), 900);
    return () => clearTimeout(timer);
  }, [key, cursor]);
  const current = result?.key === key ? result : undefined;
  return {
    data: current ? current.data : read?.peek(),
    error: current?.error,
    refresh: () => setVersion((v) => v + 1),
  };
}

function Explorer({
  workspaceId,
  drafts,
  scope,
  locations,
  renderToolbar,
}: {
  renderToolbar(refresh?: () => void): ReactNode;
  locations: Locations;
  workspaceId: string;
  drafts: Drafts;
  scope: string;
}) {
  const { t: tr } = useI18n("ui");
  const core = useCore();
  const [path, open] = useState(
    () => locations.get(scope)?.path ?? drafts.get(scope)?.file.path,
  );
  const [directory, browse] = useState(
    () =>
      locations.get(scope)?.directory ??
      path?.split("/").slice(0, -1).join("/") ??
      "",
  );
  useLayoutEffect(() => {
    locations.delete(scope);
    locations.set(scope, { path, directory });
    if (locations.size > 256)
      locations.delete(locations.keys().next().value ?? "");
  }, [locations, scope, path, directory]);
  const listing = path
    ? undefined
    : fileMetadata(core, workspaceId, directory)?.list;
  const {
    data: entries,
    error,
    refresh: refreshList,
  } = useMetadata(listing, locations.has(scope), core.state?.cursor);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {renderToolbar(path ? undefined : refreshList)}
      {path ? (
        <DocumentPane
          key={path}
          workspaceId={workspaceId}
          path={path}
          scope={scope}
          drafts={drafts}
          close={() => open(undefined)}
        />
      ) : (
        <div className="files-list flex min-h-0 flex-1 flex-col">
          {directory && (
            <Button
              variant="ghost"
              size="sm"
              className="files-parent min-w-0 justify-start text-muted-foreground"
              aria-label={tr("Parent directory")}
              title={directory}
              onClick={() =>
                browse(directory.split("/").slice(0, -1).join("/"))
              }
            >
              <Icon glyph={up} />
              <span className="truncate">{directory}</span>
            </Button>
          )}
          <div
            key={directory}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            {error || !listing ? (
              <p
                role="alert"
                className="wrap-anywhere p-2 text-sm text-destructive"
              >
                {error ?? core.error ?? tr("Workspace unavailable")}
              </p>
            ) : !entries ? (
              <p className="p-2 text-sm text-muted-foreground">
                {tr("Loading…")}
              </p>
            ) : entries.length === 0 ? (
              <p className="p-2 text-sm text-muted-foreground">
                {tr("No files to display")}
              </p>
            ) : (
              entries.map((row) => {
                const isFolder = row.kind === "directory";
                return (
                  <Button
                    key={row.path}
                    variant="ghost"
                    className="files-row w-full justify-start gap-2 border-0 font-normal pointer-coarse:min-h-11"
                    title={row.path}
                    aria-label={row.name}
                    onClick={() =>
                      isFolder ? browse(row.path) : open(row.path)
                    }
                  >
                    <Icon glyph={isFolder ? folder : file} />
                    <span className="min-w-0 truncate text-left">
                      <bdi dir="ltr">{row.name}</bdi>
                    </span>
                  </Button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Branch({
  workspace,
  returning,
}: {
  workspace: Workspace;
  returning: boolean;
}) {
  const core = useCore();
  const { data } = useMetadata(
    fileMetadata(core, workspace.id)?.branch,
    returning,
  );
  // Scratch chats and older hosts can still provide files.
  if (!data) return null;
  const name = data.branch ?? "Detached HEAD";
  return (
    <div
      className="ms-auto flex min-w-0 max-w-[42%] items-center gap-1.5 text-xs text-muted-foreground"
      title={name}
    >
      <Icon glyph={branchIcon} size={14} />
      <bdi dir="ltr" className="truncate">
        {name}
      </bdi>
    </div>
  );
}

function Browser({
  current,
  drafts,
  close,
  node,
  locations,
}: {
  locations: Locations;
  current?: Workspace;
  drafts: Drafts;
  close?: () => void;
  node: string;
}) {
  const { t: tr } = useI18n("ui");
  const { state } = useCore();
  const [override, select] = useState<string>();
  const workspaces = state?.workspaces ?? [];
  const workspace =
    workspaces.find((item) => item.id === override) ?? current ?? workspaces[0];
  const enabled = state?.plugins.some(
    (item) => item.id === "inf.files" && item.enabled !== false,
  );
  const scope = JSON.stringify([node, workspace?.id]);
  function renderToolbar(refreshList?: () => void) {
    return (
      <header className="files-workspace">
        {workspace ? (
          <div className="files-location">
            <Icon glyph={folder} size={16} />
            <NativeSelect
              size="sm"
              aria-label={tr("Workspace")}
              title={workspace.path}
              value={workspace.id}
              onChange={(event) => select(event.target.value)}
            >
              {workspaces.map((item) => (
                <NativeSelectOption key={item.id} value={item.id}>
                  {item.path.split(/[\\/]/).at(-1)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        ) : (
          <span className="font-medium">{tr("Files")}</span>
        )}
        {workspace && enabled && (
          <Branch
            key={scope}
            workspace={workspace}
            returning={locations.has(scope)}
          />
        )}
        {refreshList && (
          <Button
            size="icon"
            variant="ghost"
            aria-label={tr("Refresh files")}
            title={tr("Refresh files")}
            onClick={refreshList}
          >
            <Icon glyph={refresh} size={16} />
          </Button>
        )}
        {close && (
          <Button
            size="icon"
            variant="ghost"
            aria-label={tr("Close files")}
            title={tr("Close files")}
            onClick={close}
          >
            <Icon glyph={closeIcon} size={16} />
          </Button>
        )}
      </header>
    );
  }
  if (!enabled || !workspace) {
    return (
      <>
        {renderToolbar()}
        <p className="p-4 text-sm text-muted-foreground">
          {!enabled
            ? tr("The files plugin is unavailable on this node.")
            : tr("Open a repository in Chats to browse its files.")}
        </p>
      </>
    );
  }
  return (
    <Explorer
      key={scope}
      locations={locations}
      workspaceId={workspace.id}
      drafts={drafts}
      scope={scope}
      renderToolbar={renderToolbar}
    />
  );
}

function Panel({
  panel,
  close,
  children,
}: {
  panel: NonNullable<Selection["rightPanel"]>;
  close: () => void;
  children: ReactNode;
}) {
  const { t: tr } = useI18n("ui");
  // Moving this portal between the split pane and sheet keeps the editor model,
  // unsaved changes, scroll position and current directory across rotations.
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.style.display = "contents";
    return element;
  });
  const body = (
    <>
      {panel.header?.(tr("Close files"))}
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        ref={(el) => {
          if (el && host.parentNode !== el) el.appendChild(host);
        }}
      />
    </>
  );
  return (
    <>
      {createPortal(children, host)}
      {panel.compact ? (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          <SheetContent
            side="right"
            style={panel.sheet?.style}
            showCloseButton={false}
            className="gap-0 bg-background data-[side=right]:w-full data-[side=right]:sm:max-w-[min(90%,40rem)]"
          >
            {panel.sheet?.divider}
            <SheetTitle className="sr-only">{tr("Workspace files")}</SheetTitle>
            {body}
          </SheetContent>
        </Sheet>
      ) : (
        <aside
          aria-label={tr("Workspace files")}
          className="relative flex min-h-0 shrink-0 flex-col border-s bg-background"
        >
          {body}
        </aside>
      )}
    </>
  );
}

function Files({ workspace, chat, draft, rightPanel }: Selection) {
  const { state } = useCore();
  const [drafts] = useState<Drafts>(() => new Map());
  const [locations] = useState<Locations>(() => new Map());
  if (!state || rightPanel?.active !== id) return null;
  const node = JSON.stringify([
    state.identity.networkId,
    state.identity.nodeId,
    chat?.id ?? draft?.id,
  ]);
  const close = () => rightPanel.show();
  return (
    <Panel panel={rightPanel} close={close}>
      <Browser
        key={node}
        locations={locations}
        current={workspace}
        drafts={drafts}
        node={node}
        close={rightPanel.header ? undefined : close}
      />
    </Panel>
  );
}

function Toggle({ rightPanel, workspace }: Selection) {
  const { t: tr } = useI18n("ui");
  const core = useCore();
  const active = rightPanel?.header
    ? !!rightPanel.active
    : rightPanel?.active === id;
  const files =
    rightPanel && !active ? fileMetadata(core, workspace?.id) : undefined;
  const preload = () => {
    if (!files || document.hidden) return;
    void files.list.load().catch(() => {});
    void files.branch.load().catch(() => {});
  };
  const idle = useEffectEvent(preload);
  const key = files?.list.key;
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(idle, 180);
    document.addEventListener("visibilitychange", idle);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", idle);
    };
  }, [key]);
  if (!rightPanel) return null;
  const label =
    active && rightPanel.active !== id
      ? tr("Close right panel")
      : tr("Open chat files");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            data-right-toggle=""
            aria-label={label}
            aria-pressed={active}
            variant="ghost"
            size="icon"
            className="size-9 shrink-0 text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground md:size-7 [&>span]:-scale-x-100"
            onPointerEnter={preload}
            onFocus={preload}
            onClick={() => rightPanel.show(active ? undefined : id)}
          />
        }
      >
        <Icon glyph={sidebar} size={16} />
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {active && rightPanel.active !== id
          ? label
          : active
            ? tr("Close files")
            : workspace
              ? `Files · ${workspace.path}`
              : label}
      </TooltipContent>
    </Tooltip>
  );
}

export default defineView((ui) => {
  ui.slots.add<Selection>("workbench.header.trailing/v1", Toggle);
  ui.slots.add<Selection>("workbench.right/v1", Files);
});
