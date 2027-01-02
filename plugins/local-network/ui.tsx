import wifi from "@iconify-icons/ph/wifi-high";
import type { LanStatus } from "@inf.codes/plugin-sdk/server";
import { Button } from "@inf.codes/ui/components/button";
import {
  Monitor,
  RefreshCw,
  ShieldCheck,
} from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { StatusDot } from "@inf.codes/ui/components/status-dot";
import { Switch } from "@inf.codes/ui/components/switch";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import {
  defineView,
  errorMessage,
  type PageProps,
  useArea,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useCallback, useId, useRef, useState } from "react";
import { pluginId, type Report, readSettings } from "./client";
import { statusForDisplay } from "./network";

const settings = "settings.pages/v1";
const devices = "inf.devices/devices";

export function NetworkPanel({
  report,
  device,
  failure,
  saving,
  refreshing,
  refresh,
  configure,
  openDevices,
}: {
  report?: Report;
  device: string;
  failure: string;
  saving: boolean;
  refreshing: boolean;
  refresh(): void;
  configure(enabled: boolean): void;
  openDevices?: () => void;
}) {
  const { t: tr } = useI18n("ui");
  const control = useId();
  const hint = useId();
  const status = report?.status;
  const owner = report?.access === "owner";
  const ready = !!status?.address;
  return (
    <div className="grid min-w-0 gap-5">
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="ui-heading flex min-w-0 items-center gap-2">
            <Monitor aria-hidden="true" className="size-4 shrink-0" />
            <bdi className="wrap-anywhere">{device}</bdi>
          </h3>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="pointer-coarse:h-11"
            onClick={refresh}
            disabled={saving || refreshing}
          >
            <RefreshCw
              aria-hidden="true"
              className={refreshing ? "motion-safe:animate-spin" : undefined}
            />
            {refreshing ? tr("Refreshing…") : tr("Refresh")}
          </Button>
        </div>
        {status ? (
          <div className="ui-group">
            {owner && (
              <div className="ui-row flex-nowrap">
                <div className="min-w-0 space-y-1">
                  <Label className="leading-5" htmlFor={control}>
                    {tr("Allow local connections")}
                  </Label>
                  <p className="ui-hint" id={hint}>
                    {tr(
                      "Use a network you trust. Only devices you approve can connect.",
                    )}
                  </p>
                </div>
                <Switch
                  id={control}
                  aria-describedby={hint}
                  checked={status.enabled}
                  disabled={saving || refreshing}
                  onCheckedChange={configure}
                />
              </div>
            )}
            <div className="ui-row" role="status">
              <span className="inline-flex items-center gap-2 font-medium">
                <StatusDot active={ready} />
                {saving
                  ? tr("Updating…")
                  : ready
                    ? tr("Available")
                    : status.enabled
                      ? tr("Unavailable")
                      : tr("Off")}
              </span>
              {status.address && !saving && (
                <span className="min-w-0">
                  <span className="sr-only">{tr("LAN address")} </span>
                  <code className="select-all text-sm wrap-anywhere" dir="ltr">
                    {status.address}
                  </code>
                </span>
              )}
            </div>
          </div>
        ) : report ? (
          <p className="ui-hint">
            {report.access === "create"
              ? tr(
                  "Create a network in Inf Devices first. Then return here to allow local connections.",
                )
              : tr(
                  "Only the computer that created this network can accept local connections.",
                )}
          </p>
        ) : (
          !failure && (
            <p className="ui-hint" role="status">
              {tr("Checking local network…")}
            </p>
          )
        )}
        {report?.access === "viewer" && (
          <p className="ui-hint">
            {tr(
              "To change this setting, open Local Network on the computer that created the network.",
            )}
          </p>
        )}
        {failure && (
          <p className="text-sm text-destructive wrap-anywhere" role="alert">
            {failure}
          </p>
        )}
        {status?.error && !saving && !failure && (
          <p className="ui-hint wrap-anywhere" role="alert">
            {status.error}
          </p>
        )}
      </section>
      {status && (
        <section className="space-y-2">
          <h3 className="ui-heading flex items-center gap-2">
            <ShieldCheck aria-hidden="true" className="size-5 shrink-0" />{" "}
            {tr("Pair a device")}
          </h3>
          <ol className="list-decimal space-y-2 ps-5 text-sm leading-5 marker:text-muted-foreground">
            <li>
              {tr(
                "Connect both devices to the same network and turn on local connections on the owner computer.",
              )}
            </li>
            <li>
              {tr("On that computer, open")}{" "}
              <strong>{tr("Inf Devices")}</strong>
              {tr(", choose")} <strong>{tr("Connect phone")}</strong> {tr("or")}{" "}
              <strong>{tr("Add computer or server")}</strong> {tr("and select")}{" "}
              <strong>{tr("Use local network")}</strong>.
            </li>
            <li>
              {tr(
                "Scan the QR code or enter the one-time invitation in Inf. Approve only if all seven emoji match in order.",
              )}
            </li>
          </ol>
          <p className="ui-hint">
            {tr(
              "The address alone grants no access. LAN connections work only on this network while the owner computer keeps the same IP address.",
            )}
          </p>
        </section>
      )}
      {openDevices && (report?.access === "create" || (owner && ready)) && (
        <Button
          type="button"
          className="settings-action justify-self-start pointer-coarse:h-11"
          disabled={saving}
          onClick={openDevices}
        >
          {tr("Open Inf Devices")}
        </Button>
      )}
    </div>
  );
}

function Settings() {
  const { local, query, selected } = useCore();
  const area = useArea(settings);
  const [report, setReport] = useState<Report>();
  const [failure, setFailure] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const writing = useRef(false);
  const read = useCallback(
    () => readSettings({ local, query }, selected),
    [local, query, selected],
  );
  const refresh = useSettingsRefresh({
    enabled: !saving,
    interval: 30_000,
    read,
    onData(data) {
      if (writing.current) return;
      setReport(data);
      setRefreshing(false);
      setFailure("");
    },
    onError(reason) {
      if (writing.current) return;
      setReport(undefined);
      setRefreshing(false);
      setFailure(errorMessage(reason));
    },
  });
  async function configure(enabled: boolean) {
    if (
      writing.current ||
      refreshing ||
      selected !== null ||
      report?.access !== "owner"
    )
      return;
    writing.current = true;
    setSaving(true);
    setSaveError("");
    try {
      const result = await local<LanStatus>("plugin.call", {
        plugin: pluginId,
        method: "configure",
        params: { enabled },
      });
      const status = statusForDisplay(result);
      // An unsuccessful first bind can return Off plus a reason. The next
      // status read only knows that the listener is still off.
      if (enabled !== status.enabled)
        setSaveError(status.error || "Inf could not change local connections.");
      setReport({ access: "owner", status });
    } catch (reason) {
      setReport(undefined);
      setSaveError(errorMessage(reason));
    } finally {
      writing.current = false;
      setSaving(false);
      refresh();
    }
  }
  return (
    <NetworkPanel
      report={report}
      device={selected ?? "This computer"}
      saving={saving}
      refreshing={refreshing}
      failure={failure || saveError}
      configure={configure}
      refresh={() => {
        setSaveError("");
        setRefreshing(true);
        refresh();
      }}
      openDevices={area.canOpen(devices) ? () => area.open(devices) : undefined}
    />
  );
}

function Page({ active }: PageProps) {
  const { t: tr } = useI18n("ui");
  const { state, selected, error } = useCore();
  if (!active) return null;
  if (!state || error)
    return (
      <p className="ui-empty" role="status">
        {tr("Reconnect to the computer to check local connections.")}
      </p>
    );
  if (
    !state.plugins.some(
      (item) => item.id === pluginId && item.enabled !== false,
    )
  )
    return (
      <p className="ui-empty">
        {tr("Enable Local Network in Plugins on the selected computer.")}
      </p>
    );
  return (
    <Settings
      key={JSON.stringify([
        state.identity.networkId,
        state.identity.nodeId,
        selected,
      ])}
    />
  );
}

export default defineView((ui) => {
  const page = ui.pages.register({
    area: settings,
    id: "settings",
    render: Page,
  });
  ui.navigation.add(settings, {
    id: "settings",
    label: "Local Network",
    icon: wifi,
    order: 7,
    page,
  });
});
