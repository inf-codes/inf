import { useTranslation } from "@inf.codes/i18n";
import type { Plugin, PluginContext } from "@inf.codes/plugin-sdk";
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
  ChevronDown,
  Folder,
  LoaderCircle,
  Plus,
  RotateCw,
} from "@inf.codes/ui/components/icons";
import { MenuRows } from "@inf.codes/ui/components/menu-rows";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@inf.codes/ui/components/popover";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useChatComposer } from "../chats/model";
import { useComputers } from "../devices/display";
import { inDeviceGroup } from "../devices/group";
import { AddProject } from "./add-project";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import type { Project } from "./model";
import { ProjectSettings } from "./settings";
import { useFolders, useNodeProjects } from "./use-folders";

const itemStyle =
  "min-h-10 gap-2 pl-2 text-(length:--text-ui) data-[virtual-row]:scroll-my-2 md:pointer-fine:min-h-8";

const ProjectOptions = memo(function ProjectOptions({
  items,
  online,
}: {
  items: (Project & { path?: string })[];
  online: boolean;
}) {
  const { t } = useTranslation("projects");
  const choices = useMemo(
    () => [{ id: "", name: t("none") }, ...items],
    [items, t],
  );
  return (
    <MenuRows
      items={choices}
      loading={online && !items[0]?.path}
      id="id"
      estimate={items[0]?.path ? 46 : 32}
      label={(item) => (online ? item.name : undefined)}
    >
      {({ id, name, path }, row) => (
        <DropdownMenuRadioItem
          key={id}
          value={id}
          closeOnClick
          className={itemStyle}
          label={name}
          disabled={!online}
          {...row}
        >
          {id ? (
            <span className="block min-w-0 flex-1">
              <span className="block truncate">{name}</span>
              {path && (
                <span
                  dir="ltr"
                  className="block text-xs leading-4 text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]"
                >
                  {path}
                </span>
              )}
            </span>
          ) : (
            name
          )}
        </DropdownMenuRadioItem>
      )}
    </MenuRows>
  );
});

function ProjectPicker({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("projects");
  const computer = useComputers();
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
  const available = useNodeProjects(state, nodeId);
  const listed = projectId
    ? available.find((item) => item.id === projectId)
    : undefined;
  useEffect(() => {
    if (added && available.some((item) => item.id === added.id))
      setAdded(undefined);
  }, [added, available]);
  const { folders, retry } = useFolders(
    { state, dispatch },
    nodeId,
    active && online && (editable || !!projectId),
    listed ? undefined : id,
  );
  const project = listed ?? (added?.id === projectId ? added : undefined);
  const label =
    project?.name ?? (projectId ? t(id ? "chatFolder" : "missing") : t("none"));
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
      className="h-10 min-w-0 max-w-[24%] shrink-0 gap-1 px-1.5 font-normal text-muted-foreground sm:h-8 @max-[36rem]/editor:w-8 @max-[36rem]/editor:px-1"
      title={tooltip}
      aria-label={tooltip}
    >
      <Folder aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate @max-[36rem]/editor:hidden">{label}</span>
      {editable && (
        <ChevronDown
          className="size-3 shrink-0 @max-[36rem]/editor:hidden"
          aria-hidden="true"
        />
      )}
    </Button>
  );
  const notice = !online
    ? t("offline", { node: computer(nodeId).label })
    : folders === null
      ? t("unavailable", { node: computer(nodeId).label })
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
    const folder = projectId
      ? folders?.find((item) => item.id === projectId)
      : undefined;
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
            {t("directory", { node: computer(nodeId).label })}
          </p>
          {!projectId ? (
            <p className="text-(length:--text-ui)">{t("noFolder")}</p>
          ) : notice ? (
            <>
              <p role="alert" className="text-(length:--text-ui)">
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
          className="w-[min(21rem,calc(100vw-1rem))] max-h-[min(70dvh,var(--available-height))] overscroll-contain [overflow-anchor:none]"
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel className="truncate px-2 py-1.5">
              {t("title", { node: computer(nodeId).label })}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={projectId ?? ""}
              onValueChange={(next) => {
                if (online && !locked) onProject?.(next || undefined);
              }}
            >
              <ProjectOptions items={folders ?? available} online={online} />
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
  Component: inDeviceGroup(Projects),
  settings: [
    {
      id: "folders",
      order: 6,
      title: { ru: ru.settings, en: en.settings },
      icon: <Folder aria-hidden="true" />,
      Component: inDeviceGroup(ProjectSettings),
    },
  ],
} satisfies Plugin;
