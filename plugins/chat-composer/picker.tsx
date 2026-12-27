import { registerTranslations, useTranslation } from "@inf.codes/i18n";
import type {
  AgentInfo,
  Model,
  ModelSelector,
  SessionOptions,
} from "@inf.codes/plugin-sdk/chat";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  MenuHighlights,
  MenuOption,
} from "@inf.codes/ui/components/menu-motion";
import { SelectField } from "@inf.codes/ui/components/select";
import {
  Check,
  LoaderCircle,
  RotateCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import en from "./locales/models.en.json";
import ru from "./locales/models.ru.json";
import { ready, searchModels, selectedOptions } from "./models";

export const modelNamespace = "chat-models";
registerTranslations(modelNamespace, { en, ru });

interface Props extends ModelSelector {
  nodeId: string;
  fixed?: string;
}

const bottomInset = "pb-[calc(1rem+env(safe-area-inset-bottom))] md:pb-3";

export function AccessNotice() {
  const { t } = useTranslation(modelNamespace);
  return (
    <div
      role="note"
      className="flex items-start gap-2 rounded-lg bg-foreground/5 p-2.5 text-xs leading-4"
    >
      <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
      <div>
        <p className="font-medium">{t("accessTitle")}</p>
        <p className="mt-1 text-muted-foreground">{t("access")}</p>
      </div>
    </div>
  );
}

function Option({
  label,
  options,
  value,
  change,
  fallback,
}: {
  label: string;
  options: (string | { value: string; name: string })[];
  value?: string;
  change: (value: string) => void;
  fallback?: string;
}) {
  const { t } = useTranslation(modelNamespace);
  const field = useId();
  if (!options.length) return null;
  return (
    <div className="flex items-center justify-between gap-2 text-[13px]">
      <Label
        className="min-w-0 text-[13px] font-normal [overflow-wrap:anywhere]"
        htmlFor={field}
      >
        {label}
      </Label>
      <SelectField
        id={field}
        size="sm"
        className="max-w-[57%]"
        value={value ?? ""}
        onValueChange={change}
        items={[
          { value: "", label: fallback ?? t("automatic") },
          ...options.map((option) =>
            typeof option === "string"
              ? { value: option, label: option }
              : { value: option.value, label: option.name },
          ),
        ]}
      />
    </div>
  );
}

function Models({
  nodeId,
  provider,
  load,
  choice,
  choose,
  fixed,
}: Pick<Props, "nodeId" | "load" | "choice" | "choose" | "fixed"> & {
  provider: AgentInfo;
}) {
  const { t } = useTranslation(modelNamespace);
  const [query, setQuery] = useState("");
  const [version, reload] = useState(0);
  const [models, setModels] = useState<Model[] | null>();
  const [failure, setFailure] = useState("modelsFailed");
  const [id, select] = useState(choice?.model ?? "");
  const [effort, setEffort] = useState(choice?.effort);
  const [tier, setTier] = useState(choice?.serviceTier);
  const [plan, setPlan] = useState(choice?.promptMode === "plan");
  const [session, setSession] = useState<SessionOptions>(
    choice?.sessionOptions ?? {},
  );

  // The key changes when either the host or provider changes. Late replies
  // from a previous menu can never become choices on a different computer.
  useEffect(() => {
    let live = true;
    setModels(undefined);
    void load(nodeId, provider.id, version > 0).then(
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
  }, [nodeId, provider.id, load, version]);

  const selected = id ? models?.find((model) => model.id === id) : undefined;
  const matches = searchModels(models ?? [], query);
  const active =
    selected ?? (!id ? models?.find((item) => item.default) : undefined);
  const selectedEffort =
    effort && active?.efforts.includes(effort) ? effort : undefined;
  const selectedTier =
    tier && active?.serviceTiers.includes(tier) ? tier : undefined;
  const canPlan = provider.plan;
  const fields = provider.sessionOptions ? (active?.sessionOptions ?? []) : [];
  const sessionOptions = selectedOptions(fields, session);

  function pick(modelId: string) {
    if (modelId === id) return;
    select(modelId);
    setEffort(undefined);
    setTier(undefined);
    setSession({});
  }
  function apply() {
    choose({
      provider: provider.id,
      ...(id && { model: id }),
      ...(selectedEffort && { effort: selectedEffort }),
      ...(selectedTier && { serviceTier: selectedTier }),
      ...(canPlan && plan && { promptMode: "plan" }),
      ...(Object.keys(sessionOptions).length > 0 && { sessionOptions }),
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
      <MenuHighlights className="flex max-h-[min(34dvh,15rem)] flex-col gap-0.5 overflow-y-auto overscroll-contain">
        {!query.trim() && (
          <MenuOption
            type="button"
            aria-pressed={!id}
            className="h-10 w-full justify-start gap-2 px-2 text-[13px] font-normal sm:h-8"
            onClick={() => pick("")}
          >
            <Check className={id ? "invisible" : "size-4"} aria-hidden="true" />
            <span className="truncate">{t("providerDefault")}</span>
          </MenuOption>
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
            <MenuOption
              key={model.id}
              type="button"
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
            </MenuOption>
          ))
        )}
      </MenuHighlights>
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
        options={
          active?.serviceTiers.some((tier) => tier !== "default")
            ? active.serviceTiers
            : []
        }
        value={selectedTier}
        change={setTier}
      />
      {canPlan && (
        <Option
          label={t("promptMode")}
          fallback={t("standard")}
          options={[{ value: "plan", name: t("plan") }]}
          value={plan ? "plan" : ""}
          change={(value) => setPlan(value === "plan")}
        />
      )}
      {fields.map((field) => {
        const boolean = typeof field.currentValue === "boolean";
        const options = boolean
          ? [
              { value: "true", name: t("on") },
              { value: "false", name: t("off") },
            ]
          : (field.options ?? []);
        const initial =
          options.find((item) => item.value === String(field.currentValue))
            ?.name ?? String(field.currentValue);
        const saved = sessionOptions[field.id];
        return (
          <Option
            key={field.id}
            label={field.name}
            options={options}
            fallback={t("automaticValue", { value: initial })}
            value={saved === undefined ? "" : String(saved)}
            change={(value) =>
              setSession((previous) => {
                const next = { ...previous };
                if (!value) delete next[field.id];
                else next[field.id] = boolean ? value === "true" : value;
                return next;
              })
            }
          />
        );
      })}
      {(selectedTier === "fast" ||
        selectedTier === "ultrafast" ||
        sessionOptions.fast === true) && (
        <p className="text-xs text-muted-foreground">{t("premium")}</p>
      )}
      <div
        className={
          fixed
            ? undefined
            : `sticky bottom-0 z-10 bg-popover pt-1.5 ${bottomInset}`
        }
      >
        <Button
          type="button"
          className="h-10 w-full sm:h-8"
          disabled={models === undefined || (!!id && !selected)}
          onClick={apply}
        >
          {t(fixed ? "useDefault" : "apply")}
        </Button>
      </div>
    </>
  );
}

export function Picker({
  nodeId,
  load,
  providers,
  choice,
  choose,
  manage,
  fixed,
}: Props) {
  const { t } = useTranslation(modelNamespace);
  const [selected, change] = useState(fixed ?? choice?.provider ?? "");
  const provider = providers.find((item) => item.id === selected);
  return (
    <div
      className={`flex min-w-0 flex-col gap-2.5 ${!fixed && !ready(provider) ? bottomInset : ""}`}
    >
      {!fixed && (
        <div className="flex items-center gap-2">
          <SelectField
            className="flex-1"
            value={selected}
            aria-label={t("provider")}
            onValueChange={change}
            items={[
              { value: "", label: t("manual") },
              ...(selected && !provider
                ? [{ value: selected, label: selected, disabled: true }]
                : []),
              ...providers
                .filter((item) => ready(item) || item.id === selected)
                .map((item) => ({
                  value: item.id,
                  label: item.name,
                  icon: item.icon,
                  disabled: !ready(item),
                })),
            ]}
          />
          {manage && provider && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-10 text-muted-foreground sm:size-8"
              aria-label={t("manage")}
              title={t("manage")}
              onClick={manage}
            >
              <SlidersHorizontal aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
      {!fixed && provider?.acceptEdits && <AccessNotice />}
      {choice && selected && selected !== choice.provider && !fixed && (
        <p className="text-xs text-muted-foreground">{t("switchSession")}</p>
      )}
      {provider && ready(provider) ? (
        <Models
          key={JSON.stringify([nodeId, selected])}
          provider={provider}
          load={load}
          nodeId={nodeId}
          fixed={fixed}
          choice={choice?.provider === selected ? choice : null}
          choose={choose}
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
              onClick={() => choose(null)}
            >
              {t("useManual")}
            </Button>
          )}
        </>
      )}
      {manage && !provider && (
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
