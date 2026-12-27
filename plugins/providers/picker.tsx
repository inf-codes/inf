import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@inf.codes/ui/components/native-select";
import {
  Check,
  LoaderCircle,
  RotateCw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import { catalog } from "./catalog";
import {
  type Choice,
  type Model,
  type Provider,
  ready,
  searchModels,
} from "./model";

interface Props {
  nodeId: string;
  dispatch: Dispatch;
  providers: Provider[];
  choice: Choice | null;
  onChoose: (next: Choice | null) => void;
  manage?: () => void;
  fixed?: string;
}

const selectClass =
  "w-full [&>select]:h-10 [&>select]:w-full [&>select]:truncate sm:[&>select]:h-8";

function Option({
  label,
  options,
  value,
  change,
}: {
  label: string;
  options: string[];
  value?: string;
  change: (value: string) => void;
}) {
  const { t } = useTranslation("providers");
  const field = useId();
  if (!options.length) return null;
  return (
    <div className="flex items-center justify-between gap-2 text-[13px]">
      <Label className="text-[13px] font-normal" htmlFor={field}>
        {label}
      </Label>
      <NativeSelect
        id={field}
        className="max-w-[57%] [&>select]:h-10 sm:[&>select]:h-8 [&>select]:truncate [&>select]:w-full"
        value={value ?? ""}
        onChange={(event) => change(event.currentTarget.value)}
      >
        <NativeSelectOption value="">{t("automatic")}</NativeSelectOption>
        {options.map((option) => (
          <NativeSelectOption key={option} value={option}>
            {option}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}

function Models({
  nodeId,
  provider,
  dispatch,
  choice,
  onChoose,
  fixed,
}: Pick<Props, "nodeId" | "dispatch" | "choice" | "onChoose" | "fixed"> & {
  provider: Provider;
}) {
  const { t } = useTranslation("providers");
  const [query, setQuery] = useState("");
  const [version, reload] = useState(0);
  const [models, setModels] = useState<Model[] | null>();
  const [failure, setFailure] = useState("modelsFailed");
  const [id, select] = useState(choice?.model ?? "");
  const [effort, setEffort] = useState(choice?.effort);
  const [tier, setTier] = useState(choice?.serviceTier);

  // The key changes when either the host or provider changes. Late replies
  // from a previous menu can never become choices on a different computer.
  useEffect(() => {
    let live = true;
    setModels(undefined);
    void catalog(dispatch)
      .load(nodeId, provider.id, version > 0)
      .then(
        (list) => {
          if (live) setModels(list);
        },
        (reason) => {
          if (!live) return;
          setModels(null);
          setFailure(reason === "busy" ? "modelsBusy" : "modelsFailed");
        },
      );
    return () => {
      live = false;
    };
  }, [nodeId, provider.id, dispatch, version]);

  const selected = id ? models?.find((model) => model.id === id) : undefined;
  const matches = searchModels(models ?? [], query);
  const active =
    selected ?? (!id ? models?.find((item) => item.default) : undefined);
  const selectedEffort =
    effort && active?.efforts.includes(effort) ? effort : undefined;
  const selectedTier =
    tier && active?.serviceTiers.includes(tier) ? tier : undefined;

  function pick(modelId: string) {
    if (modelId === id) return;
    select(modelId);
    setEffort(undefined);
    setTier(undefined);
  }
  function apply() {
    onChoose({
      provider: provider.id,
      ...(id && { model: id }),
      ...(selectedEffort && { effort: selectedEffort }),
      ...(selectedTier && { serviceTier: selectedTier }),
    });
  }

  return (
    <>
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label={t("search")}
            placeholder={t("search")}
            className="h-10 pl-8 text-[13px] focus-visible:ring-1 sm:h-8"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Button
          type="button"
          size="icon-sm"
          className="size-10 text-muted-foreground sm:size-8"
          variant="ghost"
          aria-label={t("refreshModels")}
          title={t("refreshModels")}
          disabled={models === undefined}
          onClick={() => reload((v) => v + 1)}
        >
          {models === undefined ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <RotateCw aria-hidden="true" />
          )}
        </Button>
      </div>
      <div className="max-h-[min(34dvh,15rem)] overflow-y-auto overscroll-contain space-y-0.5">
        {!query.trim() && (
          <Button
            type="button"
            variant="ghost"
            aria-pressed={!id}
            className="h-10 w-full justify-start gap-2 px-2 text-[13px] font-normal sm:h-8"
            onClick={() => pick("")}
          >
            <Check className={id ? "invisible" : "size-4"} aria-hidden="true" />
            <span className="truncate">{t("providerDefault")}</span>
          </Button>
        )}
        {models === undefined ? (
          <p role="status" className="p-2 text-xs text-muted-foreground">
            {t("loadingModels")}
          </p>
        ) : models === null ? (
          <p role="alert" className="p-2 text-xs text-muted-foreground">
            {t(failure)}
          </p>
        ) : matches.length === 0 ? (
          <p role="status" className="p-2 text-xs text-muted-foreground">
            {t(query.trim() ? "noMatches" : "emptyModels")}
          </p>
        ) : (
          matches.map((model) => (
            <Button
              key={model.id}
              type="button"
              variant="ghost"
              className="h-auto min-h-10 w-full justify-start gap-2 px-2 py-1 font-normal sm:min-h-8"
              title={model.id}
              aria-pressed={model.id === id}
              onClick={() => pick(model.id)}
            >
              <Check
                aria-hidden="true"
                className={model.id === id ? "size-4" : "invisible"}
              />
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate text-[13px]">{model.name}</span>
                {model.name !== model.id && (
                  <span className="block truncate text-xs text-muted-foreground">
                    {model.id}
                  </span>
                )}
              </span>
              {model.default && (
                <span className="text-xs text-muted-foreground">
                  {t("default")}
                </span>
              )}
            </Button>
          ))
        )}
      </div>
      {!!id && models && !selected && (
        <p role="alert" className="text-xs text-muted-foreground">
          {t("missingModel", { model: id })}
        </p>
      )}
      <Option
        label={t("effort")}
        options={active?.efforts ?? []}
        value={selectedEffort}
        change={setEffort}
      />
      <Option
        label={t("serviceTier")}
        options={active?.serviceTiers ?? []}
        value={selectedTier}
        change={setTier}
      />
      {(selectedTier === "fast" || selectedTier === "ultrafast") && (
        <p className="text-xs text-muted-foreground">{t("premium")}</p>
      )}
      <Button
        type="button"
        className="h-10 w-full sm:h-8"
        disabled={models === undefined || (!!id && !selected)}
        onClick={apply}
      >
        {t(fixed ? "useDefault" : "apply")}
      </Button>
    </>
  );
}

export function Picker({
  nodeId,
  dispatch,
  providers,
  choice,
  onChoose,
  manage,
  fixed,
}: Props) {
  const { t } = useTranslation("providers");
  const [selected, change] = useState(fixed ?? choice?.provider ?? "");
  const provider = providers.find((item) => item.id === selected);
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {!fixed && (
        <NativeSelect
          className={selectClass}
          value={selected}
          aria-label={t("provider")}
          onChange={(event) => change(event.currentTarget.value)}
        >
          <NativeSelectOption value="">{t("manual")}</NativeSelectOption>
          {selected && !provider && (
            <NativeSelectOption value={selected} disabled>
              {selected}
            </NativeSelectOption>
          )}
          {providers
            .filter((item) => ready(item) || item.id === selected)
            .map((item) => (
              <NativeSelectOption
                key={item.id}
                value={item.id}
                disabled={!ready(item)}
              >
                {item.name}
              </NativeSelectOption>
            ))}
        </NativeSelect>
      )}
      {choice && selected && selected !== choice.provider && !fixed && (
        <p className="text-xs text-muted-foreground">{t("switchSession")}</p>
      )}
      {provider && ready(provider) ? (
        <Models
          key={JSON.stringify([nodeId, selected])}
          provider={provider}
          dispatch={dispatch}
          nodeId={nodeId}
          fixed={fixed}
          choice={choice?.provider === selected ? choice : null}
          onChoose={onChoose}
        />
      ) : selected ? (
        <p role="status" className="text-[13px] text-muted-foreground">
          {t("unavailable", { node: nodeId })}
        </p>
      ) : (
        <>
          <p className="text-[13px] text-muted-foreground">
            {t(providers.some(ready) ? "manualHint" : "noneReady", {
              node: nodeId,
            })}
          </p>
          {choice && (
            <Button
              type="button"
              className="h-10 sm:h-8"
              onClick={() => onChoose(null)}
            >
              {t("useManual")}
            </Button>
          )}
        </>
      )}
      {manage && (
        <Button
          variant="ghost"
          type="button"
          className="h-10 justify-start text-[13px] text-muted-foreground sm:h-8"
          onClick={manage}
        >
          <SlidersHorizontal aria-hidden="true" />
          {t("manage")}
        </Button>
      )}
    </div>
  );
}
