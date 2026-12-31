import up from "@iconify-icons/ph/arrow-up";
import refresh from "@iconify-icons/ph/arrows-clockwise";
import file from "@iconify-icons/ph/file-text";
import folder from "@iconify-icons/ph/folder-simple";
import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import {
  defineView,
  errorMessage,
  Icon,
  type PageProps,
  useCore,
} from "@inf.codes/ui-runtime";
import { useEffect, useState } from "react";
import { DocumentDialog } from "./document";

type Entry = { name: string; path: string; kind: "file" | "directory" };
type Change = { path: string; status: string };
type Row = Entry | Change;
type Result = { key: string; entries?: Row[]; error?: string };

function Explorer({
  workspaceId,
  active,
}: {
  workspaceId: string;
  active: boolean;
}) {
  const { query, state } = useCore();
  const [directory, browse] = useState("");
  const [changes, showChanges] = useState(false);
  const [path, open] = useState<string>();
  const [result, setResult] = useState<Result>();
  const [version, refreshList] = useState(0);
  const key = changes ? "status" : `list:${directory}`;
  const current = result?.key === key ? result : null;
  const cursor = state?.cursor;
  useEffect(() => {
    if (!active || path) return;
    let cancelled = false;
    const load = () => {
      query<Row[]>("plugin.call", {
        plugin: "inf.files",
        method: changes ? "status" : "list",
        params:
          changes || !directory
            ? { workspaceId }
            : { workspaceId, path: directory },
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
  }, [
    workspaceId,
    key,
    changes,
    directory,
    path,
    active,
    cursor,
    version,
    query,
  ]);
  return (
    <>
      <div className="flex items-center gap-1">
        <Button
          size="sm"
          variant={changes ? "ghost" : "secondary"}
          aria-pressed={!changes}
          onClick={() => showChanges(false)}
        >
          Browse
        </Button>
        <Button
          size="sm"
          variant={changes ? "secondary" : "ghost"}
          aria-pressed={changes}
          onClick={() => showChanges(true)}
        >
          Changes
        </Button>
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
      {!changes && directory && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-muted-foreground"
          aria-label="Parent directory"
          title={directory}
          onClick={() => browse(directory.split("/").slice(0, -1).join("/"))}
        >
          <Icon glyph={up} />
          <span className="truncate">{directory}</span>
        </Button>
      )}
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
            {changes ? "No changes" : "No files to display"}
          </p>
        ) : (
          current.entries.map((row) => {
            const isFolder = "kind" in row && row.kind === "directory";
            const status = "status" in row ? row.status : "";
            const label = "name" in row ? row.name : row.path;
            const deleted = status.includes("D");
            const meaning = deleted
              ? "Deleted"
              : status === "??"
                ? "Untracked"
                : `Git status ${status}`;
            return (
              <Button
                key={row.path}
                variant="ghost"
                className="w-full justify-start gap-2 px-2 font-normal"
                title={status ? `${row.path} · ${meaning}` : row.path}
                aria-label={status ? `Diff ${row.path}` : label}
                disabled={deleted}
                onClick={() => (isFolder ? browse(row.path) : open(row.path))}
              >
                <Icon glyph={isFolder ? folder : file} />
                <span className="truncate">{label}</span>
                {status && (
                  <Badge variant="outline" className="ml-auto font-mono">
                    {status.trim()}
                  </Badge>
                )}
              </Button>
            );
          })
        )}
      </div>
      {active && path && (
        <DocumentDialog
          key={path}
          workspaceId={workspaceId}
          path={path}
          diff={changes}
          close={() => open(undefined)}
        />
      )}
    </>
  );
}

function Files({ active }: PageProps) {
  const { state } = useCore();
  const [selected, select] = useState("");
  const workspaces = state?.workspaces ?? [];
  const workspace =
    workspaces.find((item) => item.id === selected) ?? workspaces[0];
  const enabled = state?.plugins.some((item) => item.id === "inf.files");
  return (
    <section
      aria-label="Workspace files"
      className="flex min-h-0 flex-1 flex-col gap-2 p-3"
    >
      {!enabled ? (
        <p className="p-2 text-sm text-muted-foreground">
          The files plugin is unavailable on this node.
        </p>
      ) : !workspace ? (
        <p className="p-2 text-sm text-muted-foreground">
          Open a repository in Chats to browse its files.
        </p>
      ) : (
        <>
          <NativeSelect
            className="w-full [&_select]:truncate"
            aria-label="Workspace"
            title={workspace.path}
            value={workspace.id}
            onChange={(event) => select(event.target.value)}
          >
            {workspaces.map((item) => (
              <NativeSelectOption key={item.id} value={item.id}>
                {item.path.split(/[\\/]/).at(-1)} · {item.path}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Explorer
            key={workspace.id}
            workspaceId={workspace.id}
            active={active}
          />
        </>
      )}
    </section>
  );
}

export default defineView((ui) => {
  const area = "workbench.sidebar.pages/v1";
  const page = ui.pages.register({ id: "files", area, render: Files });
  ui.navigation.add(area, {
    id: "files",
    page,
    label: "Files",
    icon: folder,
    order: 30,
  });
});
