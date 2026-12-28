import { useTranslation } from "@inf.codes/i18n";
import { isObject, type PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { Switch } from "@inf.codes/ui/components/switch";
import { RotateCw } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import {
  budget,
  type Configuration,
  configuration,
  connected,
  modelId,
  type Provider,
  plugin,
  providers,
  scopeOf,
  supported,
} from "./model";

function Machine({
  nodeId,
  scope,
  config,
  online,
  state,
  dispatch,
}: PluginContext & {
  nodeId: string;
  scope: string;
  config: Configuration;
  online: boolean;
}) {
  const { t } = useTranslation(plugin);
  const device = useComputers()(nodeId);
  const id = useId();
  const [characters, setCharacters] = useState(
    String(config.contextCharacters),
  );
  const [provider, setProvider] = useState<Provider | "chat">(
    config.selection?.provider ?? "chat",
  );
  const [model, setModel] = useState(config.selection?.model ?? "");
  const [items, setItems] = useState<{ value: string; label: string }[]>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const requested = config.enabled || preparing;
  const [error, setError] = useState<string>();
  const query = useRef(0);

  const offered = (Object.keys(providers) as Provider[]).map((value) => ({
    value,
    label: providers[value],
    disabled: !connected(state, nodeId, value),
  }));
  const ready = provider === "chat" || connected(state, nodeId, provider);
  const valid =
    budget(Number(characters)) &&
    ready &&
    (provider === "chat" ||
      (modelId(model) &&
        (!items || items.some((item) => item.value === model))));
  const changed =
    config.contextCharacters !== Number(characters) ||
    provider !== (config.selection?.provider ?? "chat") ||
    model !== (config.selection?.model ?? "");

  async function load(next: Provider) {
    const current = ++query.current;
    setLoading(true);
    setError(undefined);
    try {
      const result = await dispatch(nodeId, {
        plugin,
        action: "models",
        payload: { provider: next },
      });
      if (current !== query.current) return;
      if (isObject(result) && result.error === "auth_required") {
        setError(next === "claude-code" ? "authClaude" : "auth");
        setItems([]);
        return;
      }
      const models = Array.isArray(result)
        ? result.flatMap((item) =>
            isObject(item) && modelId(item.id) && typeof item.name === "string"
              ? [{ value: item.id, label: item.name || item.id }]
              : [],
          )
        : [];
      setItems(models);
      if (!models.length) setError("unavailable");
    } catch {
      if (current === query.current) {
        setItems([]);
        setError("unavailable");
      }
    } finally {
      if (current === query.current) setLoading(false);
    }
  }

  function toggle(enabled: boolean) {
    if (!enabled && preparing) {
      query.current++;
      setPreparing(false);
      setLoading(false);
      setItems(undefined);
      setError(undefined);
    } else if (enabled && provider !== "chat") {
      // Other devices must not start predicting with a default model while
      // the user is still choosing the provider and model for this node.
      setPreparing(true);
      void load(provider);
    } else {
      void save(enabled);
    }
  }

  async function save(enabled: boolean) {
    if (!online || saving || (enabled && !valid)) return;
    setSaving(true);
    setError(undefined);
    try {
      const result = await dispatch(nodeId, {
        plugin,
        action: "configure",
        payload: {
          scope,
          revision: config.revision,
          enabled,
          contextCharacters: enabled
            ? Number(characters)
            : config.contextCharacters,
          selection: enabled
            ? provider === "chat"
              ? null
              : { provider, model }
            : config.selection,
        },
      });
      const saved = configuration(result);
      if (
        !saved ||
        saved.enabled !== enabled ||
        saved.revision !== config.revision + 1
      )
        setError("unknown");
    } catch (reason) {
      setError(
        reason === "outcome_unknown" ||
          (reason instanceof Error && reason.message === "outcome_unknown")
          ? "unknown"
          : "failed",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <fieldset className="min-w-0">
      <legend className="ui-heading flex max-w-full items-center gap-2">
        <device.Icon className="size-4 shrink-0" aria-hidden="true" />
        <bdi className="truncate" title={device.fullName}>
          {device.label}
        </bdi>
        {!online && (
          <span className="text-muted-foreground">{t("offline")}</span>
        )}
      </legend>
      <div className="ui-group mt-2">
        <div className="flex items-center justify-between gap-4 py-4">
          <Label htmlFor={id}>{t("enable")}</Label>
          <Switch
            id={id}
            disabled={
              !online ||
              saving ||
              (!requested && (!budget(Number(characters)) || !ready))
            }
            checked={requested}
            onCheckedChange={toggle}
          />
        </div>
        <div className="space-y-2 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor={`${id}-provider`}>{t("provider")}</Label>
            <SelectField
              id={`${id}-provider`}
              className="h-10 w-full sm:h-8 sm:w-56"
              value={provider}
              disabled={!online || saving}
              items={[{ value: "chat", label: t("current") }, ...offered]}
              onValueChange={(next) => {
                query.current++;
                setProvider(supported(next) ? next : "chat");
                setModel("");
                setItems(undefined);
                setError(undefined);
                setLoading(false);
                if (requested && supported(next)) void load(next);
              }}
            />
          </div>
          {provider !== "chat" && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor={`${id}-model`}>{t("separate")}</Label>
              <div className="flex w-full min-w-0 items-center gap-1 sm:w-56">
                <SelectField
                  id={`${id}-model`}
                  value={model}
                  className="h-10 min-w-0 flex-1 sm:h-8"
                  placeholder={t("choose")}
                  items={
                    items ?? (model ? [{ value: model, label: model }] : [])
                  }
                  disabled={
                    !requested ||
                    !online ||
                    loading ||
                    saving ||
                    !ready ||
                    !items?.length
                  }
                  onValueChange={setModel}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-10 shrink-0 sm:size-8"
                  aria-label={t("refresh")}
                  title={t("refresh")}
                  disabled={
                    !requested || !online || loading || saving || !ready
                  }
                  onClick={() => void load(provider)}
                >
                  <RotateCw
                    aria-hidden="true"
                    className={loading ? "animate-spin" : ""}
                  />
                </Button>
              </div>
            </div>
          )}
          <p className="ui-hint">
            {provider === "chat"
              ? t("same")
              : t("other", { provider: providers[provider] })}
          </p>
          {provider !== "codex" && <p className="ui-hint">{t("claude")}</p>}
          {preparing && (
            <p role="status" className="ui-hint">
              {t("confirm")}
            </p>
          )}
          {!requested && provider !== "chat" && (
            <p className="ui-hint">{t("before")}</p>
          )}
          {!ready ||
          (items?.length &&
            model &&
            !items.some((item) => item.value === model)) ? (
            <p role="status" className="text-sm text-destructive">
              {t("unavailable")}
            </p>
          ) : null}
        </div>
        <div className="space-y-2 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor={`${id}-budget`}>{t("limit")}</Label>
            <Input
              id={`${id}-budget`}
              className="h-10 w-28 tabular-nums sm:h-8"
              type="number"
              inputMode="numeric"
              min={4000}
              max={120000}
              step={1}
              disabled={!online || saving}
              value={characters}
              aria-invalid={!budget(Number(characters))}
              aria-describedby={`${id}-range`}
              onChange={(event) => setCharacters(event.target.value)}
            />
          </div>
          <p className="ui-hint" id={`${id}-range`}>
            {t("range")}
          </p>
        </div>
        {(preparing || (config.enabled && changed)) && (
          <div className="flex justify-end py-3">
            <Button
              type="button"
              disabled={!online || saving || loading || !valid}
              onClick={() => void save(true)}
            >
              {t("save")}
            </Button>
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {t(error)}
        </p>
      )}
    </fieldset>
  );
}

export function PredictionSettings(context: PluginContext) {
  const { t } = useTranslation(plugin);
  const nodes = context.state.plugins.get(plugin) ?? [];
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <p className="text-(length:--text-ui) leading-5">{t("intro")}</p>
        <p className="ui-hint">{t("privacy")}</p>
        <p className="ui-hint">{t("cost")}</p>
      </div>
      {!nodes.length && (
        <p role="status" className="ui-empty">
          {t("noMachines")}
        </p>
      )}
      {nodes.map(({ nodeId, online, value }) => {
        const config = configuration(value);
        const scope = scopeOf(context.state, nodeId);
        return (
          config && (
            <Machine
              key={JSON.stringify([scope, nodeId, config.revision, online])}
              {...context}
              nodeId={nodeId}
              scope={scope}
              online={online}
              config={config}
            />
          )
        );
      })}
    </div>
  );
}
