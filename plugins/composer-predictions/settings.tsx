import { useTranslation } from "@inf.codes/i18n";
import {
  isObject,
  type PluginContext,
  useNetworkSource,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { RotateCw } from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import {
  MenuRows,
  menuWindowThreshold,
  useMenuTypeahead,
} from "@inf.codes/ui/components/menu-rows";
import {
  Select,
  SelectContent,
  SelectField,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@inf.codes/ui/components/select";
import { Switch } from "@inf.codes/ui/components/switch";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { readModels } from "../providers/model";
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
  useOwner,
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
  const owner = useOwner(nodeId, scope, config.revision);
  const id = useId();
  const [characters, setCharacters] = useState(
    String(config.contextCharacters),
  );
  const [provider, setProvider] = useState<Provider | "chat">(
    config.selection?.provider ?? "chat",
  );
  const [model, setModel] = useState(config.selection?.model ?? "");
  const [items, setItems] = useState<{ value: string; label: string }[]>();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const requested = config.enabled || preparing;
  const [error, setError] = useState<string>();
  const { typeahead, reset } = useMenuTypeahead();
  const windowed = !!items && items.length > menuWindowThreshold;
  const query = useRef(0);
  useLayoutEffect(
    () => () => {
      query.current++;
    },
    [],
  );

  const offered = (Object.keys(providers) as Provider[]).map((value) => ({
    value,
    label: providers[value],
    disabled: !connected(state, nodeId, value),
  }));
  const ready = provider === "chat" || connected(state, nodeId, provider);
  const listed = items?.some((item) => item.value === model);
  const unavailable = !!model && !!items?.length && !listed;
  const saveError = error === "unknown" || error === "failed";
  const modelError = !ready
    ? "disconnected"
    : unavailable
      ? "unavailable"
      : !saveError && error;
  const valid =
    budget(Number(characters)) &&
    ready &&
    (provider === "chat" || (modelId(model) && listed !== false));
  const changed =
    config.contextCharacters !== Number(characters) ||
    provider !== (config.selection?.provider ?? "chat") ||
    model !== (config.selection?.model ?? "");

  async function load(next: Provider) {
    if (!owner()) return;
    const current = ++query.current;
    setLoading(true);
    setError(undefined);
    try {
      const result = await dispatch(nodeId, {
        plugin,
        action: "models",
        payload: { provider: next },
      });
      if (current !== query.current || !owner()) return;
      if (isObject(result) && result.error === "auth_required") {
        setError(next === "claude-code" ? "authClaude" : "auth");
        setItems([]);
        setOpen(false);
        return;
      }
      if (!Array.isArray(result)) throw Error("Invalid model list");
      const models = readModels(result)
        .filter((item) => modelId(item.id))
        .map((item) => ({ value: item.id, label: item.name }));
      setItems(models);
      if (!models.length) {
        setError(next === "codex" ? "noModels" : "noClaudeModels");
        setOpen(false);
      }
      return models;
    } catch {
      if (current === query.current) {
        setItems([]);
        setOpen(false);
        setError("loadFailed");
      }
    } finally {
      if (current === query.current) setLoading(false);
    }
  }

  function toggle(enabled: boolean) {
    setOpen(false);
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
    if (!online || saving || (enabled && !valid) || !owner()) return;
    const selection = enabled
      ? provider === "chat"
        ? null
        : { provider, model }
      : config.selection;
    const contextCharacters = enabled
      ? Number(characters)
      : config.contextCharacters;
    setSaving(true);
    setError(undefined);
    try {
      // The owner may have restarted since this model was saved. Recheck
      // only on explicit save, never by opening Settings or reconnecting.
      if (enabled && provider !== "chat" && !items) {
        const refreshed = await load(provider);
        if (!refreshed?.some((item) => item.value === model) || !owner())
          return;
      }
      const result = await dispatch(nodeId, {
        plugin,
        action: "configure",
        payload: {
          scope,
          revision: config.revision,
          enabled,
          contextCharacters,
          selection,
        },
      });
      const saved = configuration(result);
      if (
        !saved ||
        saved.enabled !== enabled ||
        saved.contextCharacters !== contextCharacters ||
        saved.selection?.provider !== selection?.provider ||
        saved.selection?.model !== selection?.model ||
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
                setOpen(false);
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
                <Select<string>
                  items={items ?? []}
                  value={model || null}
                  disabled={!requested || !online || saving || !ready}
                  open={open && !loading && !!items?.length}
                  onOpenChange={(next) => {
                    setOpen(next);
                    if (next && !loading && !items?.length) void load(provider);
                  }}
                  onValueChange={(next) => {
                    if (next && items?.some((item) => item.value === next))
                      setModel(next);
                  }}
                >
                  <SelectTrigger
                    id={`${id}-model`}
                    aria-label={t("separate")}
                    aria-busy={loading}
                    aria-invalid={unavailable}
                    aria-describedby={
                      modelError ? `${id}-availability` : undefined
                    }
                    className="h-10 min-w-0 flex-1 sm:h-8"
                    onBlur={() => {
                      reset();
                      if (loading) setOpen(false);
                    }}
                    onKeyDownCapture={(event) => {
                      if (open || !windowed) return;
                      const index = typeahead(
                        event.nativeEvent,
                        items.findIndex((item) => item.value === model),
                        items.length,
                        (i) => items[i].label,
                      );
                      if (index === undefined) return;
                      event.preventDefault();
                      event.stopPropagation();
                      if (index >= 0) setModel(items[index].value);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setOpen(false);
                    }}
                  >
                    <SelectValue>
                      <span className="truncate">
                        {model || t(loading ? "loading" : "choose")}
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent
                    align="end"
                    className={windowed ? "w-80" : undefined}
                  >
                    <MenuRows
                      items={items ?? []}
                      id="value"
                      selected={model || undefined}
                      label={(item) => item.label}
                      estimate={44}
                    >
                      {({ value, label }, row) => (
                        <SelectItem
                          key={value}
                          value={value}
                          label={label}
                          aria-description={value !== label ? value : undefined}
                          {...row}
                        >
                          <span className="min-w-0 wrap-anywhere">
                            {label}
                            {value !== label && (
                              <span
                                aria-hidden="true"
                                className="block text-xs text-muted-foreground"
                              >
                                {value}
                              </span>
                            )}
                          </span>
                        </SelectItem>
                      )}
                    </MenuRows>
                  </SelectContent>
                </Select>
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
          {modelError && (
            <p
              role={error && !saveError ? "alert" : "status"}
              id={`${id}-availability`}
              className="text-sm text-destructive"
            >
              {t(modelError)}
            </p>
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
      {saveError && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {t(error)}
        </p>
      )}
    </fieldset>
  );
}

export function PredictionSettings(context: PluginContext) {
  const source = useNetworkSource();
  const { t } = useTranslation(plugin);
  const computer = useComputers();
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
        if (!scope)
          return (
            <p key={nodeId} role="status" className="ui-empty">
              {t("update", { computer: computer(nodeId).label })}
            </p>
          );
        return (
          config && (
            <Machine
              key={JSON.stringify([
                scope,
                nodeId,
                config.revision,
                online,
                source?.connection?.(nodeId)?.generation,
              ])}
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
