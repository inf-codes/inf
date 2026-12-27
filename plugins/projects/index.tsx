import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch, Plugin, PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@inf.codes/ui/components/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import {
  ChevronDown,
  Folder,
  LoaderCircle,
  Plus,
  RotateCw,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useChatComposer } from "../chats/model";
import { AddProject } from "./add-project";
import {
  type Project,
  type ProjectFolder,
  projects,
  readFolders,
} from "./model";

function useFolders(dispatch: Dispatch, nodeId: string, enabled: boolean) {
  const [folders, setFolders] = useState<ProjectFolder[] | null>();
  const [request, reload] = useState(0);
  useEffect(() => {
    setFolders(undefined);
    if (!enabled) return;
    let live = true;
    void dispatch(nodeId, {
      plugin: "projects",
      action: "list",
      payload: null,
    }).then(
      (result) => {
        if (live) setFolders(readFolders(result) ?? null);
      },
      () => {
        if (live) setFolders(null);
      },
    );
    return () => {
      live = false;
    };
  }, [enabled, nodeId, dispatch, request]);
  return { folders, retry: () => reload((n) => n + 1) };
}

const itemStyle = "min-h-10 gap-2 pl-2 text-[13px] md:pointer-fine:min-h-8";

function ProjectPicker({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("projects");
  const { nodeId, id, projectId, onProject, online, locked } =
    useChatComposer();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<Project>();
  const trigger = useRef<HTMLButtonElement>(null);
  const editable = !id;
  const disabled = !nodeId || (editable && (locked || !onProject));
  const active = open && !disabled;
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  const { folders, retry } = useFolders(
    dispatch,
    nodeId,
    active && online && (editable || !!projectId),
  );
  const available = useMemo(
    () =>
      projects({ state, dispatch })
        .filter((row) => row.nodeId === nodeId)
        .map((row) => row.item),
    [state, dispatch, nodeId],
  );
  const details = useMemo(
    () => new Map(folders?.map((folder) => [folder.id, folder])),
    [folders],
  );
  const project =
    available.find((item) => item.id === projectId) ??
    (added?.id === projectId ? added : undefined);
  const label = project?.name ?? (projectId ? t("missing") : t("none"));
  const tooltip = t(editable ? "choose" : "current", {
    name: label,
    node: nodeId,
  });
  const button = (
    <Button
      ref={trigger}
      type="button"
      size="sm"
      variant="ghost"
      className="h-10 min-w-0 max-w-[23%] shrink-0 gap-1 px-1.5 font-normal text-muted-foreground sm:h-8 @max-[32rem]/editor:w-8 @max-[32rem]/editor:px-1"
      title={tooltip}
      aria-label={tooltip}
    >
      <Folder
        aria-hidden="true"
        className="size-3.5 shrink-0"
        strokeWidth={1.6}
      />
      <span className="truncate @max-[32rem]/editor:hidden">{label}</span>
      {editable && (
        <ChevronDown
          className="size-3 shrink-0 @max-[32rem]/editor:hidden"
          aria-hidden="true"
        />
      )}
    </Button>
  );
  const notice = !online
    ? t("offline", { node: nodeId })
    : folders === null
      ? t("unavailable", { node: nodeId })
      : undefined;
  const loading = !notice && !folders && (
    <span
      role="status"
      className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground"
    >
      <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />
      {t("loading")}
    </span>
  );

  if (!editable) {
    const folder = projectId ? details.get(projectId) : undefined;
    return (
      <Popover open={active} onOpenChange={setOpen}>
        <PopoverTrigger disabled={disabled} render={button} />
        <PopoverContent
          side="top"
          align="start"
          sideOffset={8}
          className="w-[min(20rem,calc(100vw-1rem))] gap-2 p-3 [overflow-wrap:anywhere]"
        >
          <PopoverTitle>{folder?.name ?? label}</PopoverTitle>
          <p className="text-xs text-muted-foreground">
            {t("directory", { node: nodeId })}
          </p>
          {!projectId ? (
            <p className="text-[13px]">{t("noFolder")}</p>
          ) : notice ? (
            <>
              <p role="alert" className="text-[13px]">
                {notice}
              </p>
              {online && (
                <Button
                  variant="outline"
                  type="button"
                  size="sm"
                  onClick={retry}
                >
                  <RotateCw aria-hidden="true" />
                  {t("retry")}
                </Button>
              )}
            </>
          ) : (
            loading || (
              <p
                dir="ltr"
                className="max-h-[36dvh] overflow-y-auto overscroll-contain font-mono text-xs leading-5 whitespace-pre-wrap select-text"
              >
                {folder?.path ?? t("missing")}
              </p>
            )
          )}
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <>
      <DropdownMenu open={active} onOpenChange={setOpen}>
        <DropdownMenuTrigger disabled={disabled} render={button} />
        <DropdownMenuContent
          side="top"
          align="start"
          sideOffset={8}
          finalFocus={adding ? false : trigger}
          className="w-[min(21rem,calc(100vw-1rem))] max-h-[min(70dvh,var(--available-height))] overscroll-contain"
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel className="truncate px-2 py-1.5">
              {t("title", { node: nodeId })}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={projectId ?? ""}
              onValueChange={(next) => {
                if (online && !locked) onProject?.(next || undefined);
              }}
            >
              <DropdownMenuRadioItem
                closeOnClick
                className={itemStyle}
                value=""
                disabled={!online}
              >
                {t("none")}
              </DropdownMenuRadioItem>
              {(folders ?? available).map((item) => {
                const path = details.get(item.id)?.path;
                return (
                  <DropdownMenuRadioItem
                    key={item.id}
                    value={item.id}
                    closeOnClick
                    className={itemStyle}
                    label={item.name}
                    disabled={!online}
                  >
                    <span className="block min-w-0 flex-1">
                      <span className="block truncate">{item.name}</span>
                      {path && (
                        <span
                          dir="ltr"
                          className="block text-xs leading-4 text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]"
                        >
                          {path}
                        </span>
                      )}
                    </span>
                  </DropdownMenuRadioItem>
                );
              })}
            </DropdownMenuRadioGroup>
            {notice && (
              <p
                role="alert"
                className="px-2 py-1 text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]"
              >
                {notice}
              </p>
            )}
            {loading}
            {notice && online && (
              <DropdownMenuItem
                closeOnClick={false}
                onClick={retry}
                className={itemStyle}
              >
                <RotateCw aria-hidden="true" />
                {t("retry")}
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className={itemStyle}
            disabled={!online}
            onClick={() => setAdding(true)}
          >
            <Plus aria-hidden="true" />
            {t("add")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {adding && (
        <AddProject
          local={state.local === nodeId}
          nodeId={nodeId}
          dispatch={dispatch}
          online={online}
          locked={locked || !onProject}
          trigger={trigger}
          close={() => setAdding(false)}
          checkList={() => {
            setAdding(false);
            setOpen(true);
          }}
          created={(item) => {
            setAdded(item);
            onProject?.(item.id);
            setAdding(false);
          }}
        />
      )}
    </>
  );
}

export function Projects(context: PluginContext) {
  const { nodeId, id } = useChatComposer();
  return <ProjectPicker key={JSON.stringify([nodeId, id])} {...context} />;
}

export default {
  id: "projects",
  slot: "chat-composer.project",
  Component: Projects,
} satisfies Plugin;
