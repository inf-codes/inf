import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch, PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { SelectField } from "@inf.codes/ui/components/select";
import { ChevronDown, LoaderCircle, RotateCw } from "lucide-react";
import { useState } from "react";
import { AccessNotice, Picker } from "../chat-composer/picker";
import { useComputers } from "../devices/display";
import { catalog } from "./catalog";
import { Diagnostics } from "./diagnostics";
import { ProviderIcon } from "./icons";
import { type Provider, readProviders, ready } from "./model";
import { setDefault, useDefault } from "./preferences";
import {
  agentInfo,
  selectMachine,
  settingsMachine,
  useModelLoader,
} from "./presentation";

function MachinePage({
  nodeId,
  online,
  providers,
  dispatch,
}: {
  nodeId: string;
  online: boolean;
  providers: Provider[];
  dispatch: Dispatch;
}) {
  const { t } = useTranslation("providers");
  const computer = useComputers();
  const preferred = useDefault(nodeId);
  const load = useModelLoader(dispatch);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const [expanded, show] = useState<string>();
  const selected = providers.find((item) => item.id === preferred?.provider);

  async function change(provider?: Provider) {
    if (!online || pending) return;
    setError(undefined);
    setPending(provider?.id ?? "refresh-list");
    try {
      await dispatch(nodeId, {
        plugin: "providers",
        action: provider ? (provider.enabled ? "disable" : "enable") : "list",
        payload: provider ? { id: provider.id } : null,
      });
      catalog(dispatch).invalidate(nodeId);
      if (provider?.enabled && expanded === provider.id) show(undefined);
    } catch (error) {
      setError(
        error === "outcome_unknown"
          ? "uncertain"
          : error === "busy"
            ? "inUse"
            : "changeFailed",
      );
    } finally {
      setPending(undefined);
    }
  }

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-muted-foreground">
          {t(online ? "settingsHint" : "offline", {
            node: computer(nodeId).label,
          })}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-10 shrink-0 sm:size-8"
          disabled={!online || !!pending}
          aria-label={t("refresh")}
          title={t("refresh")}
          onClick={() => void change()}
        >
          <RotateCw
            aria-hidden="true"
            className={pending === "refresh-list" ? "animate-spin" : ""}
          />
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-[13px]">
          {t(error)}
        </p>
      )}
      {providers.some((provider) => provider.bridge) && <AccessNotice />}
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <div className="min-w-0">
          <p className="font-medium">{t("newChat")}</p>
          <p className="truncate text-muted-foreground">
            {preferred
              ? [
                  selected?.name ?? preferred.provider,
                  preferred.modelName,
                  preferred.effort,
                  preferred.serviceTier,
                  preferred.promptMode && t("plan"),
                ]
                  .filter(Boolean)
                  .join(" · ")
              : t("manual")}
          </p>
          {preferred && !ready(selected) && (
            <p className="text-muted-foreground">
              {t("unavailable", { node: computer(nodeId).label })}
            </p>
          )}
        </div>
        {preferred && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-10 shrink-0 sm:h-8"
            onClick={() => setDefault(nodeId, null)}
          >
            {t("reset")}
          </Button>
        )}
      </div>
      <ul className="divide-y border-y">
        {providers.map((provider) => {
          const { id, kind, name, available, enabled } = provider;
          const visible = expanded === id && online && ready(provider);
          const picker = visible && (
            <Picker
              fixed={id}
              choose={(next) => {
                setDefault(nodeId, next);
                show(undefined);
              }}
              choice={preferred?.provider === id ? preferred : null}
              nodeId={nodeId}
              providers={[agentInfo(provider)]}
              load={load}
            />
          );
          return (
            <li key={id} className="py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <ProviderIcon provider={provider} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" title={name}>
                    {name}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t(`kind.${kind}`)} ·{" "}
                    {t(
                      !available ? "missing" : enabled ? "enabled" : "disabled",
                    )}
                  </p>
                </div>
                {online && ready(provider) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-10 gap-1 px-2 text-[13px] sm:h-8"
                    aria-expanded={visible}
                    aria-label={t(
                      provider.bridge ? "providerSettings" : "providerModels",
                      { name },
                    )}
                    onClick={() => show(visible ? undefined : id)}
                  >
                    {t(provider.bridge ? "configure" : "models")}
                    <ChevronDown
                      className={visible ? "size-3.5 rotate-180" : "size-3.5"}
                      aria-hidden="true"
                    />
                  </Button>
                )}
                {available && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-10 text-[13px] sm:h-8"
                    disabled={!online || !!pending}
                    aria-label={t(enabled ? "disableNamed" : "enableNamed", {
                      name,
                    })}
                    onClick={() => void change(provider)}
                  >
                    {pending === id && (
                      <LoaderCircle
                        className="animate-spin"
                        aria-hidden="true"
                      />
                    )}
                    {t(enabled ? "disable" : "enable")}
                  </Button>
                )}
              </div>
              {visible && (
                <div className="mt-4 max-w-md sm:ml-7">
                  {provider.bridge ? (
                    <Diagnostics
                      key={id}
                      id={id}
                      nodeId={nodeId}
                      dispatch={dispatch}
                    >
                      {picker}
                    </Diagnostics>
                  ) : (
                    picker
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {providers.length === 0 && online && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("noProviders")}
        </p>
      )}
    </>
  );
}

export function ProviderSettings({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("providers");
  const computer = useComputers();
  const nodes = Object.keys(state.nodes).sort(
    (a, b) =>
      Number(b === state.local) - Number(a === state.local) ||
      a.localeCompare(b),
  );
  const [target, setTarget] = useState(() => settingsMachine);
  const node = target && nodes.includes(target) ? target : nodes[0];
  if (!node)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("noMachine")}
      </p>
    );
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]">
      <SelectField
        aria-label={t("computer")}
        value={node}
        onValueChange={(value) => {
          selectMachine(value);
          setTarget(value);
        }}
        items={nodes.map((nodeId) => {
          const { Icon, label } = computer(nodeId);
          return {
            value: nodeId,
            icon: <Icon aria-hidden="true" />,
            label: state.nodes[nodeId].online
              ? label
              : [label, t("notConnected")].join(" · "),
          };
        })}
      />
      <MachinePage
        key={node}
        nodeId={node}
        dispatch={dispatch}
        providers={readProviders(state, node)}
        online={state.nodes[node].online}
      />
    </div>
  );
}
