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
  type Workspace,
} from "@inf.codes/ui-runtime";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { DocumentPane, type Drafts } from "./document";

type Entry = { name: string; path: string; kind: "file" | "directory" };
type Result = { key: string; entries?: Entry[]; error?: string };

const id = "inf.files-view";
type Locations = Map<string, { path?: string; directory: string }>;

function Explorer({
  workspaceId,
  drafts,
  scope,
  locations,
}: {
  locations: Locations;
  workspaceId: string;
  drafts: Drafts;
  scope: string;
}) {
  const { query, state } = useCore();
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
  const [result, setResult] = useState<Result>();
  const [version, refreshList] = useState(0);
  const key = directory;
  const current = result?.key === key ? result : null;
  const cursor = state?.cursor;
  useEffect(() => {
    if (path) return;
    let cancelled = false;
    const load = () => {
      query<Entry[]>("plugin.call", {
        plugin: "inf.files",
        method: "list",
        params: directory ? { workspaceId, path: directory } : { workspaceId },
      }).then(
        (entries) => {
          if (!cancelled) setResult({ key, entries });
        },
        (error) => {
          if (!cancelled) setResult({ key, error: errorMessage(error) });
        },
      );
    };
    // Coalesce bursts of changes while a turn is streaming on this node.
    const timer = setTimeout(load, 100);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [workspaceId, key, directory, path, cursor, version, query]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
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
        <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
          <div className="flex items-center gap-1">
            {directory ? (
              <Button
                variant="ghost"
                size="sm"
                className="min-w-0 flex-1 justify-start text-muted-foreground"
                aria-label="Parent directory"
                title={directory}
                onClick={() =>
                  browse(directory.split("/").slice(0, -1).join("/"))
                }
              >
                <Icon glyph={up} />
                <span className="truncate">{directory}</span>
              </Button>
            ) : (
              <span className="px-2 text-sm font-medium">Files</span>
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              className="ml-auto"
              aria-label="Refresh files"
              title="Refresh files"
              onClick={() => refreshList((v) => v + 1)}
            >
              <Icon glyph={refresh} />
            </Button>
          </div>
          <div
            key={key}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            {current?.error ? (
              <p
                role="alert"
                className="wrap-anywhere p-2 text-sm text-destructive"
              >
                {current.error}
              </p>
            ) : !current?.entries ? (
              <p className="p-2 text-sm text-muted-foreground">Loading…</p>
            ) : current.entries.length === 0 ? (
              <p className="p-2 text-sm text-muted-foreground">
                No files to display
              </p>
            ) : (
              current.entries.map((row) => {
                const isFolder = row.kind === "directory";
                return (
                  <Button
                    key={row.path}
                    variant="ghost"
                    className="w-full justify-start gap-2 px-2 font-normal pointer-coarse:min-h-11"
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

function Branch({ workspace }: { workspace: Workspace }) {
  const { query } = useCore();
  const [name, setName] = useState<string>();
  useEffect(() => {
    let current = true;
    async function read() {
      try {
        const { branch } = await query<{ branch: string | null }>(
          "plugin.call",
          {
            plugin: "inf.files",
            method: "branch",
            params: { workspaceId: workspace.id },
          },
        );
        if (current) setName(branch ?? "Detached HEAD");
      } catch {
        // Scratch chats and older hosts can still provide files.
        if (current) setName(undefined);
      }
    }
    void read();
    window.addEventListener("focus", read);
    return () => {
      current = false;
      window.removeEventListener("focus", read);
    };
  }, [query, workspace.id]);
  if (!name) return null;
  return (
    <div
      className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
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
  close: () => void;
  node: string;
}) {
  const { state } = useCore();
  const [override, select] = useState<string>();
  const workspaces = state?.workspaces ?? [];
  const workspace =
    workspaces.find((item) => item.id === override) ?? current ?? workspaces[0];
  const enabled = state?.plugins.some(
    (item) => item.id === "inf.files" && item.enabled !== false,
  );
  const scope = JSON.stringify([node, workspace?.id]);
  return (
    <>
      <header className="flex min-w-0 items-center gap-2 border-b bg-sidebar py-2 ps-3 pe-2">
        <Icon glyph={folder} size={18} />
        {workspace ? (
          <div className="flex min-w-0 flex-1 flex-col">
            <NativeSelect
              size="sm"
              className="w-full min-w-0 [&_select]:truncate [&_select]:border-transparent [&_select]:bg-transparent [&_select]:pl-0 [&_select]:font-medium [&_select]:hover:bg-accent"
              aria-label="Workspace"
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
            {enabled && <Branch key={scope} workspace={workspace} />}
          </div>
        ) : (
          <span className="flex-1 font-medium">Files</span>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close files"
          title="Close files"
          onClick={close}
        >
          <Icon glyph={closeIcon} size={16} />
        </Button>
      </header>
      {!enabled || !workspace ? (
        <p className="p-4 text-sm text-muted-foreground">
          {!enabled
            ? "The files plugin is unavailable on this node."
            : "Open a repository in Chats to browse its files."}
        </p>
      ) : (
        <Explorer
          key={scope}
          locations={locations}
          workspaceId={workspace.id}
          drafts={drafts}
          scope={scope}
        />
      )}
    </>
  );
}

function Panel({
  compact,
  close,
  children,
}: {
  compact: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const [width, resize] = useState(50);
  // Moving this portal between the split pane and sheet keeps the editor model,
  // unsaved changes, scroll position and current directory across rotations.
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.style.display = "contents";
    return element;
  });
  const drag = useRef<{ start: number; percent: number; total: number }>(null);
  const change = (n: number) => resize(Math.min(75, Math.max(28, n)));
  const body = (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      ref={(el) => {
        if (el && host.parentNode !== el) el.appendChild(host);
      }}
    />
  );
  return (
    <>
      {createPortal(children, host)}
      {compact ? (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          <SheetContent
            side="right"
            showCloseButton={false}
            className="gap-0 bg-background data-[side=right]:w-full data-[side=right]:sm:max-w-[min(90%,40rem)]"
          >
            <SheetTitle className="sr-only">Workspace files</SheetTitle>
            {body}
          </SheetContent>
        </Sheet>
      ) : (
        <aside
          aria-label="Workspace files"
          className="relative flex min-h-0 shrink-0 flex-col border-s bg-background"
          style={{ width: `clamp(320px, ${width}%, calc(100% - 340px))` }}
        >
          <hr
            className="absolute inset-y-0 -left-1 z-10 m-0 h-full w-2 cursor-col-resize touch-none border-0 hover:bg-brand/20 focus-visible:bg-brand/30"
            aria-label="Resize files"
            aria-orientation="vertical"
            aria-valuenow={Math.round(width)}
            aria-valuemin={28}
            aria-valuemax={75}
            tabIndex={0}
            onDoubleClick={() => resize(50)}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft") change(width + 3);
              else if (e.key === "ArrowRight") change(width - 3);
              else if (e.key === "Enter") resize(50);
              else return;
              e.preventDefault();
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              const el = e.currentTarget;
              const pane = el.parentElement;
              const total = pane?.parentElement?.clientWidth;
              if (!total || !pane) return;
              e.preventDefault();
              el.setPointerCapture(e.pointerId);
              drag.current = {
                start: e.clientX,
                percent: (100 * pane.offsetWidth) / total,
                total,
              };
            }}
            onLostPointerCapture={() => {
              drag.current = null;
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (d && e.currentTarget.hasPointerCapture(e.pointerId))
                change(d.percent + ((d.start - e.clientX) * 100) / d.total);
            }}
          />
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
    <Panel compact={rightPanel.compact} close={close}>
      <Browser
        key={node}
        locations={locations}
        current={workspace}
        drafts={drafts}
        node={node}
        close={close}
      />
    </Panel>
  );
}

function Toggle({ rightPanel, workspace }: Selection) {
  if (!rightPanel) return null;
  const active = rightPanel.active === id;
  const label = "Open chat files";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            aria-label={label}
            aria-pressed={active}
            variant="ghost"
            size="icon"
            className="size-9 shrink-0 text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground md:size-7 [&>span]:-scale-x-100"
            onClick={() => rightPanel.show(active ? undefined : id)}
          />
        }
      >
        <Icon glyph={sidebar} size={16} />
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {active
          ? "Close files"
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
