import mouse from "@iconify-icons/ph/mouse";
import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Download,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { Label } from "@inf.codes/ui/components/label";
import { Switch } from "@inf.codes/ui/components/switch";
import { useSettingsRefresh } from "@inf.codes/ui/hooks/use-settings-refresh";
import {
  type BinaryBinding,
  nativeBinaries,
  openPrivacyPane,
  type PageProps,
  type PrivacyPane,
  useCore,
  useI18n,
  type View,
} from "@inf.codes/ui-runtime";
import { useCallback, useId, useRef, useState } from "react";
import type { DriverStatus } from "./driver";

const plugin = "inf.computer-use";
type Report = { row: BinaryBinding; status?: DriverStatus; issue?: string };

function problem(reason: unknown) {
  const code =
    reason && typeof reason === "object" && "code" in reason && reason.code;
  switch (code) {
    case "binary_download":
      return "Download failed. Check your connection or choose a local driver.";
    case "binary_package":
      return "The package failed verification. Try downloading it again.";
    case "binary_busy":
      return "An installation is already in progress. Check again in a moment.";
    case "not_found":
    case "invalid_params":
      return "Choose the Cua Driver executable or enter its full path.";
    case "binary_untrusted":
      return "Inf couldn’t verify this file or its folder. Install the verified driver or choose a trusted executable.";
    case "revision_conflict":
      return "The driver changed. Review the current settings and try again.";
    case "settings_unavailable":
      return "Open Privacy & Security in System Settings to grant access.";
    case "driver_protocol":
    case "driver_incompatible":
    case "process_closed":
      return "This program didn’t respond as Cua Driver. Install the verified version or choose another file.";
    case "process_timeout":
    case "driver_refused":
      return "Cua Driver couldn’t check access. Check your desktop session and try again.";
    case "method_not_found":
    case "unknown_method":
      return "Update Inf and the Computer Use plugin to configure the driver.";
    default:
      return "Couldn’t complete setup. Check the driver and try again.";
  }
}

function Permissions({
  status,
  busy,
  open,
}: {
  status: DriverStatus;
  busy: boolean;
  open(pane: PrivacyPane): void;
}) {
  const { t } = useI18n("ui");
  function item(
    name: string,
    granted: boolean,
    hint: string,
    pane?: PrivacyPane,
  ) {
    const Icon = granted ? CircleCheck : CircleAlert;
    return (
      <div className="ui-row">
        <div className="flex min-w-0 flex-1 basis-44 gap-2">
          <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-medium">{name}</p>
            {!granted && <p className="ui-hint mt-1">{hint}</p>}
          </div>
        </div>
        {granted ? (
          <span className="ui-hint">{t("Granted")}</span>
        ) : (
          pane && (
            <Button
              size="sm"
              variant="outline"
              aria-label={t("Open {permission} settings", { permission: name })}
              disabled={busy}
              onClick={() => open(pane)}
            >
              {t("Open settings")} <ArrowUpRight />
            </Button>
          )
        )}
      </div>
    );
  }
  const host =
    status.platform === "macos" &&
    status.host &&
    status.host !== "codes.inf.ade"
      ? status.host
      : "inf.codes";
  return (
    <section>
      <h3 className="ui-heading mb-3">{t("System access")}</h3>
      <div className="ui-group">
        {status.platform === "macos" ? (
          <>
            {item(
              t("Accessibility"),
              status.accessibility,
              t("Allow {app} to read and operate controls.", { app: host }),
              "accessibility",
            )}
            {item(
              t("Screen Recording"),
              status.screenRecording,
              t(
                "Allow {app} to identify windows. Reopen the app if macOS asks.",
                { app: host },
              ),
              "screenRecording",
            )}
            {status.secureInput &&
              item(
                t("Secure input is active"),
                false,
                t("Leave the password field, then check again."),
              )}
          </>
        ) : status.platform === "windows" ? (
          <>
            {!status.interactive &&
              item(
                t("Desktop session"),
                false,
                t("Open Inf in your signed-in Windows desktop session."),
              )}
            {item(
              "UI Automation",
              status.uia,
              t(
                "Check that Windows UI Automation is available in this session.",
              ),
            )}
            {item(
              t("Window messages"),
              status.postMessage,
              t("Run Inf and the target app at the same privilege level."),
            )}
          </>
        ) : (
          <>
            {item(
              status.display ?? t("Desktop session"),
              !!status.display,
              t("Open Inf in an X11 session or a supported Wayland session."),
            )}
            {item(
              "AT-SPI",
              status.atspi,
              t(
                "Enable the AT-SPI accessibility service in your desktop session.",
              ),
            )}
          </>
        )}
      </div>
    </section>
  );
}

function executable(path: string) {
  const file = path.trim().replace(/\/+$/, "");
  return /\.app$/i.test(file) ? `${file}/Contents/MacOS/cua-driver` : file;
}

function Setup({ enabled, revision }: { enabled: boolean; revision?: number }) {
  const { t } = useI18n("ui");
  const { local, call } = useCore();
  const api = nativeBinaries(local);
  const id = useId();
  const [report, setReport] = useState<Report>();
  const [failure, setFailure] = useState("");
  const [pending, setPending] = useState("");
  const [checking, setChecking] = useState(false);
  const [path, setPath] = useState<string>();
  const writing = useRef(false);
  const read = useCallback(async (): Promise<Report> => {
    const rows = await nativeBinaries(local).list(plugin);
    const row = rows.find(
      (b) => b.plugin === plugin && b.binary === "cua-driver",
    );
    if (!row?.install) throw { code: "method_not_found" };
    if (!row.configured) return { row };
    try {
      const status = await local<DriverStatus>("plugin.call", {
        plugin,
        method: "check",
        params: {},
      });
      return { row, status };
    } catch (reason) {
      return { row, issue: problem(reason) };
    }
  }, [local]);
  const refresh = useSettingsRefresh({
    enabled: enabled && !pending,
    cursor: revision,
    read,
    onData(data) {
      if (writing.current) return;
      setChecking(false);
      setReport(data);
    },
    onError(reason) {
      if (writing.current) return;
      setChecking(false);
      setReport(undefined);
      setFailure(problem(reason));
    },
  });
  async function run(action: string, execute: () => Promise<unknown>) {
    if (writing.current) return;
    writing.current = true;
    setPending(action);
    setFailure("");
    try {
      await execute();
      if (action !== "pick" && action !== "open") {
        setReport(undefined);
        setPath(undefined);
      }
    } catch (reason) {
      setFailure(problem(reason));
    } finally {
      writing.current = false;
      setPending("");
    }
  }
  const retry = () => {
    setFailure("");
    setChecking(true);
    refresh();
  };
  const { row, status, issue } = report ?? {};
  const pkg = row?.install?.supported ? row.install : undefined;
  const connected = row?.configured;
  const busy = !!pending || checking;
  const value = path ?? ((!pkg?.managed && row?.path) || row?.suggested || "");
  const showInstall = !connected || !!issue;
  const version =
    status?.version ?? ((!connected || pkg?.managed) && pkg?.version);
  const loading = (
    <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" />
  );
  const install = row && pkg && (
    <Button
      variant={showInstall ? "default" : "outline"}
      disabled={busy}
      onClick={() => run("install", () => api.install(row))}
    >
      {pending === "install" ? loading : !pkg.cached && <Download />}
      {pending === "install"
        ? t("Installing…")
        : pkg.cached && !connected
          ? t("Reconnect")
          : t("Install Cua Driver")}
    </Button>
  );
  return (
    <>
      <div className="ui-group">
        <div className="ui-row flex-nowrap">
          <div className="min-w-0 flex-1">
            <Label htmlFor={id}>{t("Enable Computer Use")}</Label>
            <p className="ui-hint mt-1">
              {t(
                "Approve each app in chat before the agent can use it. Turning this off revokes access.",
              )}
            </p>
          </div>
          <Switch
            id={id}
            checked={enabled}
            disabled={!!pending}
            onCheckedChange={(enabled) =>
              run("enable", () =>
                call("plugins.enable", { id: plugin, enabled }),
              )
            }
          />
        </div>
      </div>
      {enabled && (
        <section>
          <h3 className="ui-heading mb-3">Cua Driver</h3>
          <div className="ui-group" aria-busy={busy}>
            {row ? (
              <>
                <div className="ui-row">
                  <div className="min-w-0 flex-1 basis-44" role="status">
                    <div className="flex flex-wrap items-center gap-1.5 font-medium">
                      {status?.ready && <CircleCheck className="size-4" />}
                      {status
                        ? status.ready
                          ? t("Ready")
                          : t("Access needed")
                        : connected
                          ? t("Check the driver")
                          : row.path
                            ? t("Reconnect the driver")
                            : pkg?.cached
                              ? t("Already downloaded")
                              : t("Set up on this computer")}
                      {version && (
                        <span className="font-normal text-muted-foreground">
                          v{version}
                        </span>
                      )}
                    </div>
                    <p className="ui-hint mt-1">
                      {connected
                        ? pkg?.managed
                          ? t("Installed by Inf")
                          : t("Custom executable")
                        : !pkg
                          ? t(
                              "No download is available for this system. Choose an existing executable.",
                            )
                          : pkg.cached
                            ? t(
                                "Inf will verify the saved files before connecting.",
                              )
                            : t(
                                "{size} MB from {host}. Inf checks the files before running them.",
                                {
                                  size: Math.ceil(pkg.bytes / 1_000_000),
                                  host: pkg.host,
                                },
                              )}
                    </p>
                  </div>
                  <div className="settings-actions flex flex-wrap gap-2">
                    {showInstall ? (
                      install
                    ) : (
                      <Button variant="outline" disabled={busy} onClick={retry}>
                        {checking ? loading : <RefreshCw />} {t("Check again")}
                      </Button>
                    )}
                    {row.path && (
                      <Button
                        variant="ghost"
                        disabled={busy}
                        onClick={() => run("unbind", () => api.unbind(row))}
                      >
                        {t("Disconnect")}
                      </Button>
                    )}
                  </div>
                </div>
                <details
                  className="group py-3"
                  open={(!pkg && !connected) || undefined}
                >
                  <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-md font-medium focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                    <ChevronDown className="size-4 -rotate-90 group-open:rotate-0" />
                    {row.path ? t("Driver file") : t("Use an existing driver")}
                  </summary>
                  {row.path && (
                    <code
                      dir="ltr"
                      className="my-2 block select-text rounded-lg bg-muted p-2 text-xs"
                    >
                      {row.path}
                    </code>
                  )}
                  <form
                    className="mt-3 space-y-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!busy && value.trim())
                        void run("bind", () =>
                          api.bind(row, executable(value)),
                        );
                    }}
                  >
                    <Label htmlFor={`${id}-path`}>{t("Executable path")}</Label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        id={`${id}-path`}
                        className="flex-1 basis-44 font-mono"
                        autoComplete="off"
                        disabled={busy}
                        spellCheck={false}
                        value={value}
                        onChange={(e) => setPath(e.target.value)}
                        dir="ltr"
                        placeholder="cua-driver"
                      />
                      <Button
                        type="button"
                        className="settings-action"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          run("pick", async () => {
                            const file = await api.pick();
                            if (file) setPath(executable(file));
                          })
                        }
                      >
                        <FolderOpen /> {t("Browse…")}
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <p className="ui-hint min-w-0 flex-1 basis-48">
                        {t(
                          "Only connect a file you trust. Inf will run it to check access.",
                        )}
                      </p>
                      <Button
                        type="submit"
                        className="settings-action"
                        variant="secondary"
                        disabled={
                          busy ||
                          !value.trim() ||
                          (connected &&
                            !issue &&
                            executable(value) === row.path)
                        }
                      >
                        {pending === "bind" && loading} {t("Connect and check")}
                      </Button>
                    </div>
                  </form>
                  {!showInstall && pkg && !pkg.managed && (
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                      <span className="ui-hint">
                        {t("Verified version {version} from {host}", {
                          version: pkg.version,
                          host: pkg.host,
                        })}
                      </span>
                      {install}
                    </div>
                  )}
                </details>
              </>
            ) : (
              !failure && (
                <div role="status" className="ui-row justify-start gap-2">
                  {loading} {t("Checking driver…")}
                </div>
              )
            )}
          </div>
        </section>
      )}
      {(failure || (enabled && issue)) && (
        <div className="flex flex-wrap items-center gap-3" role="alert">
          <CircleAlert className="size-4 text-destructive" />
          <span className="min-w-0 flex-1 basis-40">
            {t(failure || issue || "")}
          </span>
          {enabled && showInstall && (
            <Button variant="outline" size="sm" disabled={busy} onClick={retry}>
              {t("Check again")}
            </Button>
          )}
        </div>
      )}
      {enabled && status && (
        <Permissions
          status={status}
          busy={busy}
          open={(pane) => run("open", () => openPrivacyPane(local, pane))}
        />
      )}
    </>
  );
}

// Register with the trusted Settings view so this page can also enable the
// optional server. Preserve the existing page slots on older desktop hosts.
export function registerComputerUse(ui: Parameters<View>[0], area: string) {
  if (typeof nativeBinaries !== "function") return;
  const id = "computer-use";
  const page = ui.pages.register({
    area,
    id,
    localOnly: true,
    render: ComputerUse,
  });
  ui.navigation.add(area, {
    id,
    page,
    label: "Computer Use",
    icon: mouse,
    order: 9,
  });
}

function ComputerUse({ active }: PageProps) {
  const { state, selected } = useCore();
  const { t } = useI18n("ui");
  if (!active || selected !== null || !state) return null;
  const entry = state.plugins.find(({ id }) => id === plugin);
  if (!entry)
    return (
      <p className="ui-hint">
        {t(
          "Install the Computer Use plugin on this computer to set up Cua Driver.",
        )}
      </p>
    );
  return (
    <Setup
      key={state.identity.nodeId}
      enabled={entry.enabled !== false}
      revision={entry.bindingRevision}
    />
  );
}
