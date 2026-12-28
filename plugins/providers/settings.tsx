import { useTranslation } from "@inf.codes/i18n";
import type { Dispatch, PluginContext } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import {
  ChevronDown,
  LoaderCircle,
  Plus,
  RotateCw,
} from "@inf.codes/ui/components/icons";
import { SelectField } from "@inf.codes/ui/components/select";
import { Switch } from "@inf.codes/ui/components/switch";
import { useState } from "react";
import { useComputers } from "../devices/display";
import { catalog } from "./catalog";
import { Environment } from "./environment";
import { ProviderIcon } from "./icons";
import { type Provider, readProviders } from "./model";
import { selectMachine, settingsMachine } from "./presentation";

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
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const [expanded, show] = useState<string>();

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
        <p className="text-(length:--text-ui) text-muted-foreground">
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
        <p role="alert" className="text-(length:--text-ui)">
          {t(error)}
        </p>
      )}
      {providers.length > 0 && (
        <ul className="ui-group @container">
          {providers.map((provider) => {
            const { id, kind, name, enabled } = provider;
            const visible = expanded === id && online && enabled;
            return (
              <li key={id} className="py-4">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-2 @min-[21rem]:gap-x-3">
                  <ProviderIcon provider={provider} />
                  <div className="min-w-0 flex-1">
                    <p
                      className="text-sm font-medium [overflow-wrap:anywhere]"
                      title={name}
                    >
                      {name}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t(`kind.${kind}`)} ·{" "}
                      {t(enabled ? "enabled" : "disabled")}
                    </p>
                  </div>
                  {online && enabled && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-10 gap-1 px-2 text-(length:--text-ui) @max-[21rem]:bg-muted @max-[21rem]:px-2 sm:h-8"
                      aria-expanded={visible}
                      aria-label={t("env.forProvider", { name })}
                      onClick={() => show(visible ? undefined : id)}
                    >
                      <span className="@max-[21rem]:hidden">
                        {t("env.button")}
                      </span>
                      <span className="flex items-center gap-1 @min-[21rem]:hidden">
                        <Plus
                          aria-hidden="true"
                          className="size-3.5 in-aria-expanded:rotate-45 motion-safe:transition-transform ease-ui"
                        />
                        ENV
                      </span>
                      <ChevronDown
                        className="size-3.5 @max-[21rem]:hidden motion-safe:transition-transform ease-ui in-aria-expanded:rotate-180"
                        aria-hidden="true"
                      />
                    </Button>
                  )}
                  <span className="relative flex items-center">
                    {pending === id && (
                      <LoaderCircle
                        className="absolute right-full mr-1 size-4 motion-safe:animate-spin"
                        aria-hidden="true"
                      />
                    )}
                    <Switch
                      checked={enabled}
                      disabled={!online || !!pending}
                      aria-label={name}
                      title={t(enabled ? "disableNamed" : "enableNamed", {
                        name,
                      })}
                      aria-busy={pending === id}
                      onCheckedChange={() => void change(provider)}
                    />
                  </span>
                </div>
                {visible && (
                  <div className="ui-reveal mt-4 min-w-0 rounded-xl border bg-background p-3">
                    <Environment
                      key={id}
                      id={id}
                      nodeId={nodeId}
                      dispatch={dispatch}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {providers.length === 0 && online && (
        <p role="status" className="ui-empty">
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
      <p role="status" className="ui-empty">
        {t("noMachine")}
      </p>
    );
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]">
      <SelectField
        aria-label={t("computer")}
        className="h-10 w-full sm:h-8 sm:w-fit"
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
        providers={readProviders(state, node).filter(
          (provider) => provider.available,
        )}
        online={state.nodes[node].online}
      />
    </div>
  );
}
