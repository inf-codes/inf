import { useTranslation } from "@inf.codes/i18n";
import type { PluginContext } from "@inf.codes/plugin-sdk";
import { ActionList } from "@inf.codes/ui/components/action-list";
import { Button } from "@inf.codes/ui/components/button";
import {
  PencilLine,
  Plus,
  RotateCw,
  Trash2,
} from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import { toast } from "@inf.codes/ui/components/toast";
import { useId, useMemo, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { AddProject } from "./add-project";
import { EditProject, type ProjectEdit } from "./edit-project";
import type { ProjectFolder } from "./model";
import { useFolders } from "./use-folders";

function ProjectRow({
  folder,
  edit,
}: {
  folder: ProjectFolder;
  edit: (edit: ProjectEdit) => void;
}) {
  const { t } = useTranslation("projects");
  const pathId = useId();
  return (
    <>
      <div className="min-w-0 flex-1">
        <p dir="auto" className="text-sm font-medium">
          {folder.name}
        </p>
        <p
          id={pathId}
          dir="ltr"
          className="mt-0.5 text-xs leading-5 whitespace-pre-wrap text-muted-foreground select-text"
        >
          {folder.path}
        </p>
      </div>
      <div className="flex gap-1">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-10 text-muted-foreground md:pointer-fine:size-8"
          aria-label={t("renameNamed", { name: folder.name })}
          aria-describedby={pathId}
          title={t("rename")}
          onClick={(event) =>
            edit({ action: "rename", folder, trigger: event.currentTarget })
          }
        >
          <PencilLine aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-10 text-muted-foreground hover:text-destructive md:pointer-fine:size-8"
          aria-label={t("deleteNamed", { name: folder.name })}
          aria-describedby={pathId}
          title={t("delete")}
          onClick={(event) =>
            edit({ action: "delete", folder, trigger: event.currentTarget })
          }
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
    </>
  );
}

function MachineProjects({
  state,
  dispatch,
  nodes,
  nodeId,
  select,
}: PluginContext & {
  nodes: string[];
  nodeId: string;
  select: (id: string) => void;
}) {
  const { t } = useTranslation("projects");
  const computer = useComputers();
  const online = state.nodes[nodeId].online;
  const { folders, retry } = useFolders({ state, dispatch }, nodeId, online);
  const add = useRef<HTMLButtonElement>(null);
  const [dialog, setDialog] = useState<
    { action: "add"; existing: Set<string> } | ProjectEdit
  >();
  const pin = dialog && dialog.action !== "add" ? dialog.folder.id : undefined;
  const rows = useMemo(
    () =>
      !!folders?.length && (
        <ActionList
          items={folders}
          estimate={67}
          pin={pin}
          className="ui-group"
          rowClassName="flex items-center gap-2 py-3"
        >
          {(folder) => <ProjectRow folder={folder} edit={setDialog} />}
        </ActionList>
      ),
    [folders, pin],
  );
  const close = () => setDialog(undefined);
  const checkList = () => {
    close();
    retry();
  };

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SelectField
          aria-label={t("computer")}
          className="h-10 min-w-0 sm:h-8"
          value={nodeId}
          onValueChange={select}
          items={nodes.map((id) => {
            const { Icon, label } = computer(id);
            return {
              value: id,
              label: state.nodes[id].online
                ? label
                : t("notConnected", { node: label }),
              icon: <Icon aria-hidden="true" />,
            };
          })}
        />
        <Button
          type="button"
          ref={add}
          className="h-10 sm:h-8"
          disabled={!online}
          onClick={() =>
            setDialog({
              action: "add",
              existing: new Set(folders?.map(({ id }) => id)),
            })
          }
        >
          <Plus aria-hidden="true" />
          {t("add")}
        </Button>
      </div>
      {!online ? (
        <p role="status" className="ui-empty">
          {t("offline", { node: computer(nodeId).label })}
        </p>
      ) : folders === null ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="text-sm">
            {t("unavailable", { node: computer(nodeId).label })}
          </p>
          <Button
            type="button"
            className="h-10 sm:h-8"
            variant="outline"
            onClick={retry}
          >
            <RotateCw aria-hidden="true" />
            {t("retry")}
          </Button>
        </div>
      ) : (
        rows || (
          <p role="status" className="ui-empty">
            {folders
              ? t("empty", { node: computer(nodeId).label })
              : t("loading")}
          </p>
        )
      )}
      {dialog?.action === "add" ? (
        <AddProject
          local={state.local === nodeId}
          nodeId={nodeId}
          dispatch={dispatch}
          online={online}
          locked={false}
          trigger={add}
          close={close}
          checkList={checkList}
          created={({ id, name }) => {
            if (dialog.existing.has(id))
              toast.add({ title: t("alreadyAdded", { name }) });
            checkList();
          }}
        />
      ) : (
        dialog && (
          <EditProject
            edit={dialog}
            current={folders?.find((item) => item.id === dialog.folder.id)}
            nodeId={nodeId}
            dispatch={dispatch}
            online={online}
            fallback={add}
            close={close}
            checkList={checkList}
          />
        )
      )}
    </div>
  );
}

export function ProjectSettings(context: PluginContext) {
  const { t } = useTranslation("projects");
  const { state } = context;
  const nodes = Object.keys(state.nodes).sort(
    (a, b) =>
      Number(b === state.local) - Number(a === state.local) ||
      Number(state.nodes[b].online) - Number(state.nodes[a].online) ||
      a.localeCompare(b),
  );
  const [target, setTarget] = useState(nodes[0]);
  const nodeId = nodes.includes(target) ? target : nodes[0];
  if (!nodeId)
    return (
      <p role="status" className="ui-empty">
        {t("noMachine")}
      </p>
    );
  return (
    <MachineProjects
      key={nodeId}
      {...context}
      nodes={nodes}
      nodeId={nodeId}
      select={setTarget}
    />
  );
}
