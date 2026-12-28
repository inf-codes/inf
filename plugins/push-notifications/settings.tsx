import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type PluginContext,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Globe, Monitor, Smartphone } from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { SelectField } from "@inf.codes/ui/components/select";
import { Switch } from "@inf.codes/ui/components/switch";
import { useEffect, useId, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { useChatNavigation } from "../workbench/context";
import {
  levels,
  messageError,
  pluginId,
  type Settings,
  settings,
} from "./model";
import { Phones } from "./phones";
import { channel, type Device, device } from "./platform";

interface Props {
  nodeId: string;
  online: boolean;
  local: boolean;
  dispatch: Dispatch;
  config: Settings;
}

const hint = "text-(length:--text-ui) leading-5 text-muted-foreground";
const icons = { desktop: Monitor, mobile: Smartphone, web: Globe };

function ThisDevice({ nodeId, dispatch, config, online }: Props) {
  const { t } = useTranslation(pluginId);
  const target = channel();
  const Icon = icons[target];
  const mobile = target === "mobile";
  const enabled = config[`${target}Enabled`];
  const [status, setStatus] = useState<Device>();
  const [result, setResult] = useState<string>();
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);

  useEffect(() => {
    if (!online || busy) return;
    const refresh = () => {
      const current = ++generation.current;
      void device(dispatch, nodeId, "status")
        .then((value) => {
          if (current === generation.current) setStatus(value);
        })
        .catch(() => {
          if (current === generation.current) setResult("failed");
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      generation.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [nodeId, dispatch, online, busy]);

  async function act(operation: "enable" | "disable" | "settings" | "test") {
    if (busy || !online) return;
    setBusy(true);
    setResult(undefined);
    try {
      if (operation === "test") {
        const accepted =
          mobile && status?.localOnly
            ? (await dispatch(nodeId, {
                plugin: pluginId,
                action: "device",
                payload: { operation },
              })) === true
            : await dispatch(nodeId, {
                plugin: pluginId,
                action: "test",
                payload: { channel: target },
              }).then(
                (response) =>
                  isObject(response) &&
                  Array.isArray(response.channels) &&
                  response.channels.includes(target),
              );
        setResult(accepted ? "tested" : "notSent");
      } else {
        setStatus(await device(dispatch, nodeId, operation));
      }
    } catch (reason) {
      setResult(messageError(reason));
    } finally {
      setBusy(false);
    }
  }

  const allowed = status?.permission === "granted";
  const blocked = status?.permission === "denied";
  const unsupported = status?.permission === "unsupported";
  const ready = allowed && status?.enabled;
  function description() {
    if (!online) return "offline";
    if (!status) return "loading";
    if (!enabled) return "deviceHint.channelOff";
    if (unsupported) return "deviceHint.unsupported";
    if (blocked) return "deviceHint.blocked";
    if (mobile && status.canUpgrade) return "deviceHint.upgrade";
    if (mobile && status.localOnly) return "deviceHint.local";
    if (mobile) return ready ? "deviceHint.remote" : "deviceHint.privacy";
    if (!ready) return "deviceHint.off";
    return target === "desktop" ? "deviceHint.desktop" : "deviceHint.ready";
  }

  return (
    <section aria-busy={busy}>
      <h3 className="ui-heading inline-flex items-center gap-2">
        <Icon aria-hidden="true" className="size-4" /> {t("device")}
      </h3>
      <p className={`mt-1 ${hint}`}>{t(description())}</p>
      {online && status && !unsupported && (
        <div className="mt-3 flex flex-wrap items-center gap-2 empty:hidden pointer-coarse:[&>button]:min-h-11">
          {enabled && (!ready || status.canUpgrade) && !blocked && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void act("enable")}
            >
              {t(allowed ? "enable" : "allow")}
            </Button>
          )}
          {enabled && blocked && mobile && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void act("settings")}
            >
              {t("system")}
            </Button>
          )}
          {ready && enabled && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void act("test")}
            >
              {t("test")}
            </Button>
          )}
          {mobile && status.enabled && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void act("disable")}
            >
              {t("disable")}
            </Button>
          )}
        </div>
      )}
      {result && (
        <p
          role="status"
          className={`mt-2 text-sm ${result === "tested" ? "text-muted-foreground" : "text-destructive"}`}
        >
          {t(result)}
        </p>
      )}
    </section>
  );
}

function Preferences(props: Props) {
  const { dispatch, nodeId, config, online, local } = props;
  const { t } = useTranslation(pluginId);
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState<string>();
  async function edit(key: keyof Settings, value: string | boolean) {
    if (!online || busy || value === config[key]) return;
    fail(undefined);
    setBusy(true);
    try {
      const confirmed = await dispatch(nodeId, {
        plugin: pluginId,
        action: "configure",
        payload: { [key]: value },
      });
      if (!isObject(confirmed) || confirmed[key] !== value) fail("uncertain");
    } catch (reason) {
      fail(messageError(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <ThisDevice {...props} />
      <fieldset className="min-w-0" aria-busy={busy}>
        <legend className="ui-heading mb-2">{t("routing")}</legend>
        <div className="ui-group">
          {(
            [
              "desktopEnabled",
              "webEnabled",
              "mobileEnabled",
              "activeDeviceFirst",
            ] as const
          ).map((field) => (
            <div key={field} className="ui-row">
              <div className="min-w-0 flex-1">
                <Label htmlFor={id + field} className="leading-5">
                  {t(field)}
                </Label>
                {field === "activeDeviceFirst" && (
                  <p className={`mt-1 ${hint}`}>{t("activeHint")}</p>
                )}
              </div>
              <Switch
                id={id + field}
                disabled={!online || busy}
                checked={config[field]}
                onCheckedChange={(checked) => void edit(field, checked)}
              />
            </div>
          ))}
        </div>
      </fieldset>
      <fieldset className="min-w-0">
        <legend className="ui-heading">{t("rules")}</legend>
        <p className={`mt-1 mb-2 ${hint}`}>{t("rulesHint")}</p>
        <div className="ui-group">
          {(["defaultLevel", "childLevel"] as const).map((field) => (
            <div key={field} className="ui-row">
              <Label htmlFor={id + field} className="min-w-0 flex-1">
                {t(field)}
              </Label>
              <SelectField
                id={id + field}
                disabled={!online || busy}
                className="h-10 w-full sm:h-8 sm:w-52"
                value={config[field]}
                items={levels
                  .filter(
                    (item) => field === "childLevel" || item !== "inherit",
                  )
                  .map((value) => ({ value, label: t(`levels.${value}`) }))}
                onValueChange={(next) => void edit(field, next)}
              />
            </div>
          ))}
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {t(error)}
        </p>
      )}
      {local && online && <Phones nodeId={nodeId} dispatch={dispatch} />}
    </>
  );
}

export function NotificationSettings({ state, dispatch }: PluginContext) {
  const { t } = useTranslation(pluginId);
  const id = useId();
  const computer = useComputers();
  const { selected } = useChatNavigation();
  const [choice, choose] = useState(selected?.nodeId ?? state.local);
  const sources = (state.plugins.get(pluginId) ?? []).flatMap(
    ({ nodeId, online, value }) => {
      const config = settings(value);
      return config ? [{ nodeId, online, config }] : [];
    },
  );
  const source =
    sources.find((s) => s.nodeId === choice) ??
    sources.find((s) => s.online) ??
    sources[0];
  if (!source)
    return (
      <p role="status" className="ui-empty">
        {t("empty")}
      </p>
    );
  return (
    <div className="min-w-0 space-y-7">
      {sources.length > 1 && (
        <div className="ui-row">
          <Label htmlFor={id}>{t("computer")}</Label>
          <SelectField
            id={id}
            className="h-10 w-full sm:h-8 sm:w-52"
            value={source.nodeId}
            items={sources.map(({ nodeId }) => ({
              value: nodeId,
              label: computer(nodeId).label,
            }))}
            onValueChange={choose}
          />
        </div>
      )}
      <Preferences
        key={source.nodeId}
        {...source}
        local={source.nodeId === state.local}
        dispatch={dispatch}
      />
    </div>
  );
}
