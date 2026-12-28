import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type Json,
  type Plugin,
  type PluginContext,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  LoaderCircle,
  RotateCw,
  Sparkles,
} from "@inf.codes/ui/components/icons";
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
import { useId, useMemo, useRef, useState } from "react";
import { chatIdentity } from "../chat-renderer/disclosure";
import { useComputers } from "../devices/display";
import { ProviderIcon } from "../providers/icons";
import {
  type Model,
  readModels,
  readProviders,
  ready,
} from "../providers/model";

const plugin = "chat-title-generation";
type Settings = {
  revision: number;
  enabled: boolean;
  provider: string | null;
  model: string | null;
};

function settings(data: Json | undefined): Settings | undefined {
  if (
    isObject(data) &&
    typeof data.revision === "number" &&
    Number.isSafeInteger(data.revision) &&
    data.revision >= 0 &&
    typeof data.enabled === "boolean" &&
    (data.provider === null ||
      data.provider === "codex" ||
      data.provider === "claude-code") &&
    (data.model === null ||
      (data.provider &&
        typeof data.model === "string" &&
        data.model.length <= 128))
  ) {
    const { revision, enabled, provider, model } = data;
    return { revision, enabled, provider, model };
  }
}

function ModelPicker({
  node,
  provider,
  value,
  dispatch,
  disabled,
  choose,
}: {
  node: string;
  provider: string | null;
  value: string | null;
  dispatch: Dispatch;
  disabled: boolean;
  choose: (model: string) => void;
}) {
  const { t } = useTranslation(plugin);
  const id = useId();
  const [models, setModels] = useState<Model[]>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const pending = useRef(false);

  // The host may need to contact a service. Only opening the picker or
  // explicitly refreshing it requests a catalog, never a render or reconnect.
  async function load() {
    if (pending.current || disabled || !provider) return;
    pending.current = true;
    setLoading(true);
    setError(undefined);
    try {
      const result = await dispatch(node, {
        plugin,
        action: "models",
        payload: { provider },
      });
      if (isObject(result) && result.error === "auth_required") {
        setError(provider === "codex" ? "codexAuth" : "claudeAuth");
        setOpen(false);
        setModels(undefined);
        return;
      }
      const rows = readModels(result);
      setModels(rows);
      if (!rows.length) {
        setError(provider === "codex" ? "noModels" : "loadFailed");
        setOpen(false);
      }
    } catch {
      setOpen(false);
      setModels(undefined);
      setError("loadFailed");
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }

  const missing = models && !models.some((item) => item.id === value) && value;
  const message = error ?? (missing ? "missingModel" : undefined);
  const items = useMemo(
    () => (models ?? []).map(({ id, name }) => ({ value: id, label: name })),
    [models],
  );
  const { typeahead, reset } = useMenuTypeahead();
  const windowed = items.length > menuWindowThreshold;
  const Icon = loading ? LoaderCircle : RotateCw;
  return (
    <div className="grid min-w-0 content-start gap-2">
      <Label htmlFor={id}>{t("model")}</Label>
      <div className="flex min-w-0 items-center gap-1 @max-[14rem]:flex-wrap">
        <Select<string>
          items={items}
          value={value}
          disabled={disabled}
          open={open && !loading && items.length > 0}
          onOpenChange={(next) => {
            // Mount the menu with its real options so keyboard focus lands
            // on a selectable row even when discovery finishes later.
            setOpen(next);
            if (next && !models?.length) void load();
          }}
          onValueChange={(next) => {
            if (next && !loading && models?.some((item) => item.id === next))
              choose(next);
          }}
        >
          <SelectTrigger
            id={id}
            className="h-9 w-full flex-1 @max-[14rem]:h-auto @max-[14rem]:min-h-11 @max-[14rem]:basis-full @max-[14rem]:[&_[data-slot=select-value]]:whitespace-normal"
            aria-label={t("model")}
            aria-busy={loading}
            aria-describedby={message ? `${id}-hint` : undefined}
            onBlur={() => {
              reset();
              if (loading) setOpen(false);
            }}
            onKeyDownCapture={(event) => {
              if (!windowed || open || loading || disabled) return;
              const index = typeahead(
                event.nativeEvent,
                items.findIndex((item) => item.value === value),
                items.length,
                (i) => items[i].label,
              );
              if (index === undefined) return;
              event.preventDefault();
              event.stopPropagation();
              if (index >= 0) choose(items[index].value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") setOpen(false);
            }}
          >
            <SelectValue placeholder={t("chooseModel")}>
              <span className="truncate @max-[14rem]:whitespace-normal @max-[14rem]:[overflow-wrap:anywhere]">
                {loading ? t("loading") : (value ?? t("chooseModel"))}
              </span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent
            className={
              windowed
                ? "w-[min(max(var(--anchor-width),20rem),var(--available-width))]"
                : undefined
            }
          >
            <MenuRows
              items={items}
              id="value"
              selected={value ?? undefined}
              estimate={46}
              label={(item) => item.label}
            >
              {({ value, label }, row) => (
                <SelectItem key={value} value={value} label={label} {...row}>
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {label}
                    {value !== label && (
                      <span className="block text-xs text-muted-foreground">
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
          variant="ghost"
          size="icon"
          className="size-9 shrink-0 pointer-coarse:size-[44px]"
          disabled={disabled || loading}
          aria-label={t("refresh")}
          onClick={() => void load()}
        >
          <Icon
            className={loading ? "motion-safe:animate-spin" : ""}
            aria-hidden="true"
          />
        </Button>
      </div>
      {message && (
        <p id={`${id}-hint`} role="status" className="ui-hint">
          {t(message)}
        </p>
      )}
    </div>
  );
}

function Machine({
  node,
  state,
  dispatch,
  saved,
}: PluginContext & { node: string; saved: Settings }) {
  const { t } = useTranslation(plugin);
  const id = useId();
  const providers = readProviders(state, node).filter(
    (p) =>
      ready(p) &&
      ((p.id === "codex" && p.kind === "codex") ||
        (p.id === "claude-code" && p.kind === "claude")),
  );
  const items = providers
    .filter((p) => p.bridge)
    .map((provider) => ({
      value: provider.id,
      label: provider.id === "codex" ? "Codex" : t("claude"),
      icon: <ProviderIcon provider={provider} />,
    }));
  const online = state.nodes[node]?.online;
  const [confirmed, setConfirmed] = useState<Settings>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const current =
    confirmed && confirmed.revision > saved.revision ? confirmed : saved;
  const { provider, model, enabled } = current;
  const available = items.some((item) => item.value === provider);
  const blocked = !online || saving;

  async function save(change: Partial<Omit<Settings, "revision">>) {
    if (blocked) return;
    setSaving(true);
    setError(undefined);
    const next = { ...current, ...change };
    try {
      const reply = settings(
        await dispatch(node, { plugin, action: "update", payload: next }),
      );
      if (
        !reply ||
        reply.revision <= current.revision ||
        reply.provider !== next.provider ||
        reply.model !== next.model ||
        reply.enabled !== next.enabled
      )
        return setError("uncertain");
      setConfirmed(reply);
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : reason;
      setError(
        code === "outcome_unknown"
          ? "uncertain"
          : code === "busy"
            ? "conflict"
            : "failed",
      );
    } finally {
      setSaving(false);
    }
  }

  const hint = !online
    ? "offlineHint"
    : !items.length
      ? providers.length
        ? "noBridge"
        : "noProviders"
      : provider && !available
        ? "missingProvider"
        : undefined;
  return (
    <>
      <div className="py-3">
        <Label
          htmlFor={id}
          className="flex min-h-8 cursor-pointer items-center justify-between gap-3 leading-5 @max-[14rem]:flex-col @max-[14rem]:items-start"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <Sparkles
              className="size-4 shrink-0 text-muted-foreground @max-[14rem]:hidden"
              aria-hidden="true"
            />
            {t("title")}
          </span>
          <Switch
            id={id}
            checked={enabled}
            disabled={blocked || (!enabled && !items.length)}
            aria-describedby={`${id}-hint`}
            onCheckedChange={(enabled) => void save({ enabled })}
          />
        </Label>
        <p
          id={`${id}-hint`}
          className="ui-hint mt-1 max-w-prose @min-[28rem]:ml-6.5"
        >
          {t("description")}
        </p>
      </div>
      {enabled && (
        <div className="grid min-w-0 grid-cols-1 gap-4 py-4 @min-[30rem]:grid-cols-2">
          <div className="grid min-w-0 content-start gap-2">
            <Label htmlFor={`${id}-provider`}>{t("provider")}</Label>
            <SelectField
              id={`${id}-provider`}
              aria-label={t("provider")}
              className="h-9 w-full"
              disabled={blocked || !items.length}
              value={provider}
              items={items}
              placeholder={
                provider === "claude-code"
                  ? t("claude")
                  : provider
                    ? "Codex"
                    : t("chooseProvider")
              }
              onValueChange={(next) => {
                if (next !== provider)
                  void save({ provider: next, model: null });
              }}
            />
            {provider === "claude-code" && (
              <p className="ui-hint">{t("claudeHint")}</p>
            )}
          </div>
          <ModelPicker
            key={JSON.stringify([provider, available])}
            node={node}
            provider={provider}
            value={model}
            dispatch={dispatch}
            disabled={blocked || !available}
            choose={(model) => void save({ model })}
          />
        </div>
      )}
      {hint && (
        <p className="ui-hint py-3" role="status">
          {t(hint)}
        </p>
      )}
      {error && (
        <p className="py-3" role="alert">
          {t(error)}
        </p>
      )}
    </>
  );
}

function TitleSettings({ state, dispatch }: PluginContext) {
  const { t } = useTranslation(plugin);
  const computer = useComputers();
  const id = useId();
  const nodes = Object.keys(state.nodes).sort();
  const [target, setTarget] = useState(
    () => state.local ?? nodes.find((id) => state.nodes[id].online) ?? nodes[0],
  );
  // Keep the selected computer visible across disconnects. Do not silently
  // move its settings to another online machine.
  const node = nodes.includes(target) ? target : nodes[0];
  const owner = state.nodes[node];
  // Two groups can both have an online node called "desktop". Discard its
  // pending saves and model picker when ownership changes, even on A → B → A.
  const { scope } = chatIdentity(state, node, undefined);
  const catalog = owner?.snapshot?.plugins.plugins;
  const entry = isObject(catalog) ? catalog[plugin] : null;
  const saved =
    isObject(entry) && entry.digest === null && entry.status === "enabled"
      ? settings(owner?.snapshot?.plugins[plugin])
      : undefined;
  const options = nodes.map((value) => {
    const { label, Icon } = computer(value);
    return {
      value,
      label: state.nodes[value].online
        ? label
        : [label, t("offline")].join(" · "),
      icon: <Icon aria-hidden="true" />,
    };
  });

  return (
    <section className="ui-group @container" aria-label={t("title")}>
      {nodes.length > 1 && (
        <div className="ui-row">
          <Label htmlFor={id}>{t("computer")}</Label>
          <SelectField
            id={id}
            aria-label={t("computer")}
            value={node}
            items={options}
            placeholder={computer(node).label}
            className="h-9 w-full @min-[24rem]:w-60"
            onValueChange={setTarget}
          />
        </div>
      )}
      {nodes.length === 1 && (!state.local || !owner?.online) && (
        <div className="ui-row">
          <span>{t("computer")}</span>
          <span className="flex min-w-0 items-center gap-2 text-muted-foreground [&_svg]:size-4 [&_svg]:shrink-0">
            {options[0].icon}
            <span className="truncate">{options[0].label}</span>
          </span>
        </div>
      )}
      {saved ? (
        <Machine
          key={JSON.stringify([scope, node, owner.online])}
          node={node}
          state={state}
          dispatch={dispatch}
          saved={saved}
        />
      ) : (
        <p role="status" className="ui-hint py-3">
          {t(owner?.online ? "unsupported" : "offlineHint")}
        </p>
      )}
    </section>
  );
}

export default {
  id: plugin,
  slot: "chats.settings",
  optional: true,
  Component: TitleSettings,
} satisfies Plugin;
