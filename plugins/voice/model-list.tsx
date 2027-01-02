import { Button } from "@inf.codes/ui/components/button";
import { Check, Download, RotateCw } from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import { useCore } from "@inf.codes/ui-runtime";
import { useVoiceLabels } from "./i18n";
import { type Model, useModels } from "./models";
import {
  type Language,
  languageFor,
  selectedModel,
  usePreference,
  voice,
} from "./preferences";

export function LocalModels({ showList }: { showList: boolean }) {
  const t = useVoiceLabels();
  const { state, selected, error } = useCore();
  if (!state || error)
    return showList ? (
      <p role="status" className="ui-hint">
        {t("offline")}
      </p>
    ) : null;
  const node = state.identity.nodeId;
  return (
    <Catalog
      key={JSON.stringify([state.identity.networkId, node, selected])}
      node={node}
      label={selected ?? t("thisComputer")}
      showList={showList}
    />
  );
}

function Catalog({
  node,
  label,
  showList,
}: {
  node: string;
  label: string;
  showList: boolean;
}) {
  const t = useVoiceLabels();
  const preference = usePreference(node);
  const { models, pending, error, refresh, download } = useModels("settings");
  const selected = selectedModel(models, preference);
  const languages = selected?.languages ?? [];
  const languageLabel = t(
    selected?.id.startsWith("whisper-") ? "language" : "packLanguage",
  );
  const downloads = models?.filter((m) => m.status === "downloading");
  const active = pending || !!downloads?.length;
  const failure = !showList
    ? undefined
    : models === null
      ? "listFailed"
      : error;
  // The fallback model is derived. A remote reset must not generate a
  // new preference write merely because this page is open.
  if (!showList && !downloads?.length) return null;

  return (
    <div className="w-full min-w-0 space-y-3">
      <h3 className="ui-heading">{t("modelsTitle")}</h3>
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
        <p role="status" className="ui-hint">
          {t("loading")}
        </p>
      )}
      {models && (
        <>
          <p className="ui-hint">
            {showList
              ? t(selected ? "installedHint" : "downloadHint", { node: label })
              : label}
          </p>
          {showList && selected && languages.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-(length:--text-ui)">{languageLabel}</span>
              <SelectField<Language>
                aria-label={languageLabel}
                className="h-10 w-full sm:h-8 sm:w-40"
                value={languageFor(selected, preference)}
                onValueChange={(language) =>
                  voice.choose(node, selected.id, language)
                }
                items={(["auto", ...languages] as const).map((value) => ({
                  value,
                  label: t(value),
                }))}
              />
              {selected.preview === "stream" &&
                languageFor(selected, preference) === "auto" && (
                  <p className="ui-hint w-full">{t("autoHint")}</p>
                )}
            </div>
          )}
          <ul className="ui-group">
            {(showList ? models : downloads)?.map((m) => (
              <ModelRow
                key={m.id}
                model={m}
                selected={selected?.id === m.id}
                disabled={!!active && m.status !== "ready"}
                choose={() => voice.choose(node, m.id)}
                download={() => void download(m.id)}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function ModelRow({
  model,
  selected,
  disabled,
  choose,
  download,
}: {
  model: Model;
  selected: boolean;
  disabled: boolean;
  choose(): void;
  download(): void;
}) {
  const t = useVoiceLabels();
  const { id, status, bytes, received, name } = model;
  const hint = t(`hintByModel.${id}`, { defaultValue: model.licence });
  const size = t("mb", { size: Math.round(bytes / 1_000_000) });
  const percent = Math.floor((received / bytes) * 100);
  const failed = status === "failed";
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p
            className="text-sm font-medium [overflow-wrap:anywhere]"
            title={model.licence}
          >
            {name}
          </p>
          {model.preview && (
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] leading-4 text-muted-foreground">
              {t(model.preview === "stream" ? "live" : "phrases")}
            </span>
          )}
        </div>
        <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
          {size} · {hint}
        </p>
        {status === "downloading" && (
          <div className="mt-1 flex items-center gap-2">
            <progress
              aria-label={t("install", { name })}
              value={received}
              max={bytes}
              className="h-1 w-full min-w-0 flex-1 accent-foreground"
            />
            <span className="text-xs tabular-nums text-muted-foreground">
              {percent}%
            </span>
          </div>
        )}
        {(failed || status === "invalid") && (
          <p role="alert" className="mt-1 text-xs text-destructive">
            {t(failed ? "downloadFailed" : "damaged")}
          </p>
        )}
      </div>
      {status === "ready" ? (
        <Button
          type="button"
          size="sm"
          variant={selected ? "ghost" : "outline"}
          className="pointer-coarse:min-h-10"
          aria-pressed={selected}
          aria-label={t(selected ? "chosenModel" : "chooseModel", { name })}
          disabled={disabled}
          onClick={choose}
        >
          {selected && <Check aria-hidden="true" />}
          {t(selected ? "chosen" : "choose")}
        </Button>
      ) : (
        (status === "available" || failed) && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="pointer-coarse:min-h-10"
            disabled={disabled}
            aria-label={t(failed ? "retryModel" : "install", { name })}
            onClick={download}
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
    </li>
  );
}
