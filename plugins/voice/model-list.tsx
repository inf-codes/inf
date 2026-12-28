import { useTranslation } from "@inf.codes/i18n";
import type { PluginContext } from "@inf.codes/plugin-sdk";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@inf.codes/ui/components/alert-dialog";
import { Button } from "@inf.codes/ui/components/button";
import {
  Check,
  Download,
  RotateCw,
  Trash2,
  X,
} from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import { useContext, useEffect, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { NavigationContext } from "../workbench/context";
import { inProgress, type Model, useModels } from "./models";
import { selectedModel, usePreference, voice } from "./preferences";

// Opening settings from an unconfigured microphone should land on the computer
// in the composer, even if a different computer owns the selected project.
let setupNode: string | undefined;
export function requestSetup(node: string) {
  setupNode = node;
}

export function LocalModels(context: PluginContext) {
  const { t } = useTranslation("voice");
  const { state } = context;
  const computer = useComputers();
  const navigation = useContext(NavigationContext);
  const nodes = Object.keys(state.nodes).sort(
    (a, b) =>
      Number(state.nodes[b].online) - Number(state.nodes[a].online) ||
      Number(b === state.local) - Number(a === state.local) ||
      a.localeCompare(b),
  );
  const [target, setTarget] = useState(
    setupNode ??
      navigation?.selected?.nodeId ??
      navigation?.destination?.nodeId ??
      nodes[0],
  );
  const node = nodes.includes(target) ? target : nodes[0];
  const section = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!setupNode) return;
    setupNode = undefined;
    section.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="w-full min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 ref={section} tabIndex={-1} className="ui-heading">
          {t("modelsTitle")}
        </h3>
        {node && (
          <SelectField
            aria-label={t("computer")}
            className="h-10 w-full sm:h-8 sm:w-40"
            value={node}
            onValueChange={setTarget}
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
        )}
      </div>
      {node && state.nodes[node].online ? (
        <Catalog key={node} {...context} node={node} />
      ) : (
        <p
          role="status"
          className="text-(length:--text-ui) text-muted-foreground"
        >
          {t("offline")}
        </p>
      )}
    </div>
  );
}

function Catalog({ dispatch, state, node }: PluginContext & { node: string }) {
  const { t } = useTranslation("voice");
  const computer = useComputers();
  const preference = usePreference(node);
  const { models, pending, error, refresh, change } = useModels(
    dispatch,
    node,
    state.nodes[node].snapshot?.plugins.voice,
  );
  const ready =
    models?.filter((m) => m.status === "ready").map((m) => m.id) ?? [];
  const selected = selectedModel(ready, preference);
  const active = models?.some(inProgress);
  const failure = models === null ? "listFailed" : error;

  // Keep the first installation selected when a later download appears
  // earlier in the catalogue. Removing it selects the next available one.
  useEffect(() => {
    if (selected && preference.model !== selected) voice.choose(node, selected);
  }, [node, selected, preference.model]);

  return (
    <>
      {failure && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="text-(length:--text-ui)">
            {t(`management.${failure}`)}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={refresh}
          >
            <RotateCw aria-hidden="true" />
            {t("refresh")}
          </Button>
        </div>
      )}
      {models === undefined && (
        <p
          role="status"
          className="text-(length:--text-ui) text-muted-foreground"
        >
          {t("loading")}
        </p>
      )}
      {models && (
        <>
          <p className="text-(length:--text-ui) leading-5 text-muted-foreground [overflow-wrap:anywhere]">
            {t(selected ? "installedHint" : "downloadHint", {
              node: computer(node).label,
            })}
          </p>
          {selected?.startsWith("whisper-") && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-(length:--text-ui)">{t("language")}</span>
              <SelectField
                aria-label={t("language")}
                className="h-10 w-full sm:h-8 sm:w-40"
                value={preference.language}
                onValueChange={(language) =>
                  voice.choose(node, selected, language)
                }
                items={(["auto", "ru", "en"] as const).map((value) => ({
                  value,
                  label: t(value),
                }))}
              />
            </div>
          )}
          <ul className="ui-group">
            {models.map((m) => (
              <ModelRow
                key={m.id}
                model={m}
                node={node}
                selected={selected === m.id}
                disabled={
                  pending ||
                  (!!active &&
                    !inProgress(m) &&
                    m.status !== "ready" &&
                    m.status !== "invalid")
                }
                change={change}
              />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function ModelRow({
  model,
  node,
  selected,
  disabled,
  change,
}: {
  model: Model;
  node: string;
  selected: boolean;
  disabled: boolean;
  change: ReturnType<typeof useModels>["change"];
}) {
  const { t } = useTranslation("voice");
  const { id, name, status, bytes, received } = model;
  const size = t("mb", { size: Math.round(bytes / 1_000_000) });
  const percent = Math.floor((received / bytes) * 100);
  const busy = inProgress(model);
  const installed = status === "ready";
  const failed = status === "failed";

  return (
    <li className="flex items-center justify-between gap-2 py-3">
      <div className="min-w-0 flex-1">
        <p
          className="text-sm font-medium [overflow-wrap:anywhere]"
          title={model.licence}
        >
          {name}
        </p>
        <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
          {size} · {t(`hintByModel.${id}`, { defaultValue: model.licence })}
        </p>
        {busy && (
          <div className="mt-1 flex items-center gap-2">
            <progress
              aria-label={t("install", { name })}
              value={received}
              max={bytes}
              className="h-1 w-full min-w-0 flex-1 accent-foreground"
            />
            <span className="text-xs tabular-nums text-muted-foreground">
              {status === "cancelling" ? t("cancelling") : `${percent}%`}
            </span>
          </div>
        )}
        {(failed || status === "invalid") && (
          <p role="alert" className="mt-1 text-xs text-destructive">
            {t(failed ? "downloadFailed" : "damaged")}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {busy ? (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="pointer-coarse:size-10"
            disabled={disabled || status === "cancelling"}
            aria-label={t("cancelDownload", { name })}
            title={t("cancelDownload", { name })}
            onClick={() => void change("cancelDownload", id)}
          >
            <X aria-hidden="true" />
          </Button>
        ) : installed ? (
          <Button
            type="button"
            size="sm"
            variant={selected ? "ghost" : "outline"}
            className="pointer-coarse:min-h-10"
            aria-pressed={selected}
            aria-label={t(selected ? "chosenModel" : "chooseModel", { name })}
            disabled={disabled}
            onClick={() => voice.choose(node, id)}
          >
            {selected && <Check aria-hidden="true" />}
            {t(selected ? "chosen" : "choose")}
          </Button>
        ) : (
          status !== "invalid" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="pointer-coarse:min-h-10"
              disabled={disabled}
              aria-label={t(failed ? "retryModel" : "install", { name })}
              onClick={() => void change("installModel", id)}
            >
              {failed ? (
                <RotateCw aria-hidden="true" />
              ) : (
                <Download aria-hidden="true" />
              )}
              {t(failed ? "retry" : "download")}
            </Button>
          )
        )}
        {(installed || status === "invalid") && (
          <RemoveModel
            name={name}
            node={node}
            disabled={disabled}
            onRemove={() => void change("removeModel", id)}
          />
        )}
      </div>
    </li>
  );
}

function RemoveModel({
  name,
  node,
  disabled,
  onRemove,
}: {
  name: string;
  node: string;
  disabled: boolean;
  onRemove: () => void;
}) {
  const { t } = useTranslation("voice");
  const [open, setOpen] = useState(false);
  const computer = useComputers();
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger
        render={
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="text-muted-foreground hover:text-destructive pointer-coarse:size-10"
            disabled={disabled}
            aria-label={t("removeModel", { name })}
            title={t("removeModel", { name })}
          />
        }
      >
        <Trash2 aria-hidden="true" />
      </AlertDialogTrigger>
      <AlertDialogContent className="w-[calc(100%-2rem)]">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("removeTitle", { name })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("removeHint", { node: computer(node).fullName })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("keep")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              setOpen(false);
              onRemove();
            }}
          >
            {t("remove")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
