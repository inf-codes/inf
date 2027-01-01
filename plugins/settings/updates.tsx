import { Button } from "@inf.codes/ui/components/button";
import {
  ArrowUpRight,
  CircleArrowUp,
  CircleCheck,
  ShieldAlert,
} from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { Switch } from "@inf.codes/ui/components/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import { onPreference, savePreference } from "@inf.codes/ui/lib/preferences";
import {
  type AppUpdate,
  type AppUpdateAction,
  type Translate,
  useCore,
  useI18n,
} from "@inf.codes/ui-runtime";
import { useEffect, useId, useSyncExternalStore } from "react";

type Enabled = Exclude<AppUpdate, { enabled: false }>;
const automaticKey = "inf.codes.automatic-updates";
type Snapshot = {
  update?: AppUpdate | null;
  pending?: boolean;
  error?: string;
};

// The rail and Settings are separate slots. Share the local app's status
// across both, independently of the computer selected for remote work.
let snapshot: Snapshot = {};
const listeners = new Set<() => void>();
function publish(change: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...change };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const read = () => snapshot;

function busy(update: Enabled) {
  return [
    "checking",
    "downloading",
    "progress",
    "verifying",
    "installing",
  ].includes(update.status);
}

export function useUpdates() {
  const { t: tr, locale } = useI18n("ui");
  const { local } = useCore();
  const { update, pending, error } = useSyncExternalStore(subscribe, read);
  const enabled = update?.enabled === false ? null : update;
  const version = enabled?.ready ?? enabled?.available;
  const notice =
    version && enabled && !busy(enabled) && enabled.status !== "signatureFailed"
      ? tr(
          enabled.ready
            ? "Version {version} is ready to install"
            : "Version {version} is available",
          { version },
        )
      : undefined;
  async function send(command: AppUpdateAction) {
    if (snapshot.pending) return;
    publish({ pending: true, error: undefined });
    try {
      await local("updates.action", command);
      if (command.operation === "automatic")
        savePreference(automaticKey, String(command.enabled));
    } catch {
      publish({ error: "Couldn’t complete the update request. Try again." });
    } finally {
      publish({ pending: false });
      window.dispatchEvent(new Event("inf:updates"));
    }
  }
  function act() {
    if (!enabled || busy(enabled)) return;
    if (enabled.status === "signatureFailed")
      return send({ operation: "check" });
    if (enabled.ready) {
      return send({
        operation: enabled.status === "permission" ? "settings" : "install",
        version: enabled.ready,
        ...(enabled.platform === "desktop" && {
          locale: locale.split("-")[0] === "ru" ? "ru" : "en",
        }),
      });
    }
    if (enabled.available)
      return send({ operation: "download", version: enabled.available });
    return send({ operation: "check" });
  }
  return { update, pending, error: error && tr(error), notice, act, send };
}

export function useUpdateWatcher() {
  const { local } = useCore();
  useEffect(() => {
    let active = true;
    let reading = false;
    let dirty = false;
    async function refresh() {
      if (reading) {
        dirty = true;
        return;
      }
      reading = true;
      try {
        let update = await local<AppUpdate | null>("updates.info", {});
        // Share only the switch. Update checks and installation commands
        // always target the local shell and never travel over the relay.
        if (active && update && update.enabled !== false && !snapshot.pending) {
          let value: string | null = null;
          try {
            value = localStorage.getItem(automaticKey);
          } catch {
            // A private WebView can still show the native setting.
          }
          if (
            (value === "true" || value === "false") &&
            update.automatic !== (value === "true")
          ) {
            await local("updates.action", {
              operation: "automatic",
              enabled: value === "true",
            });
            update = await local<AppUpdate | null>("updates.info", {});
          }
        }
        if (active) publish({ update: update?.current ? update : null });
      } catch {
        // Older app builds don't have a local updater.
        if (active && !snapshot.update) publish({ update: null });
      } finally {
        reading = false;
        if (active && dirty) {
          dirty = false;
          void refresh();
        }
      }
    }
    const unsubscribe = onPreference(automaticKey, refresh);
    window.addEventListener("inf:updates", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    void refresh();
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener("inf:updates", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [local]);
}

export function UpdateIndicator({
  notice,
  onClick,
  pending,
}: {
  notice: string;
  onClick: () => void;
  pending?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className="hidden size-11 rounded-xl text-brand min-[380px]:inline-flex md:mt-auto md:size-9 md:rounded-lg"
            aria-label={notice}
            disabled={pending}
            onClick={onClick}
          />
        }
      >
        <CircleArrowUp className="size-5" />
      </TooltipTrigger>
      <TooltipContent side="right">{notice}</TooltipContent>
    </Tooltip>
  );
}

function description(update: Enabled, tr: Translate) {
  const version = update.ready ?? update.available ?? "";
  switch (update.status) {
    case "idle":
      return "";
    case "checking":
      return tr("Checking for updates…");
    case "current":
      return tr("You’re up to date");
    case "available":
      return update.automatic
        ? tr(
            "Version {version} is available. Download now or wait for an unmetered network.",
            { version },
          )
        : tr("Version {version} is available", { version });
    case "downloading":
      return tr("Downloading update…");
    case "progress":
      return update.percent === undefined
        ? tr("Downloading update…")
        : tr("Downloading update · {percent}%", { percent: update.percent });
    case "verifying":
      return tr("Verifying signature…");
    case "ready":
      return tr("Version {version} is ready to install", { version });
    case "installing":
      return tr("Installing update…");
    case "permission":
      return tr(
        "Allow installs from inf.codes in Android settings. Then return here and tap Install.",
      );
    case "checkFailed":
      return tr("Couldn’t check for updates. Try again.");
    case "downloadFailed":
      return tr("Download interrupted. Check your connection and try again.");
    case "signatureFailed":
      return tr("Couldn’t verify this update. Installation blocked.");
    case "installFailed":
      return tr(
        "Couldn’t install the update. Check your installation permissions and try again.",
      );
  }
}

function actionLabel(update: Enabled, tr: Translate) {
  if (update.status === "signatureFailed") return tr("Check for updates");
  if (update.status === "permission") return tr("Open Android settings");
  if (update.ready)
    return update.platform === "android"
      ? tr("Install")
      : tr("Install and restart");
  if (update.available)
    return update.size
      ? tr("Download ({size} MB)", { size: Math.ceil(update.size / 1048576) })
      : tr("Download");
  return tr("Check for updates");
}

export function UpdateSettings() {
  const { t: tr } = useI18n("ui");
  const { update, pending, error, act, send } = useUpdates();
  const id = useId();
  if (!update) return null;
  const enabled = update.enabled === false ? null : update;
  const version = enabled?.ready ?? enabled?.available;
  const blocked = enabled?.status === "signatureFailed";
  const failed = !!error || enabled?.status.endsWith("Failed");
  return (
    <section aria-label={tr("App updates")}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="ui-heading">{tr("App updates")}</h3>
        <span className="text-xs text-muted-foreground">
          {update.platform === "desktop"
            ? tr("This computer")
            : tr("This phone")}
        </span>
      </div>
      <div className="ui-group">
        <div className="ui-row">
          <div className="min-w-0 flex-1 basis-44">
            <div className="flex flex-wrap items-center gap-x-2">
              <h4 className="font-medium">
                inf.codes {update.current}
                {update.build && (
                  <span className="text-muted-foreground">
                    {" "}
                    ({update.build})
                  </span>
                )}
              </h4>
              {version && !blocked && (
                <a
                  className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-10"
                  href={`https://github.com/inf-codes/inf/releases/tag/v${encodeURIComponent(version)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {tr("What’s new")}
                  <ArrowUpRight aria-hidden="true" className="size-3" />
                </a>
              )}
            </div>
            <p
              role="status"
              aria-live={enabled?.status === "progress" ? "off" : "polite"}
              className={`mt-0.5 flex items-start gap-1.5 text-(length:--text-ui) empty:hidden ${failed ? "text-danger" : "text-muted-foreground"}`}
            >
              {blocked && <ShieldAlert className="mt-0.5 size-4 shrink-0" />}
              {enabled?.status === "current" && !failed && (
                <CircleCheck className="mt-0.5 size-4 shrink-0 text-brand" />
              )}
              {error ??
                (enabled
                  ? description(enabled, tr)
                  : update.platform === "ios"
                    ? tr("Use the App Store or TestFlight to update this app.")
                    : tr("In-app updates are unavailable in this build."))}
            </p>
            {enabled?.status === "progress" && (
              <progress
                aria-label={tr("Download progress")}
                className="mt-2 block h-1.5 w-full overflow-hidden rounded-full accent-brand"
                max={100}
                value={enabled.percent}
              />
            )}
          </div>
          {enabled && (
            <Button
              variant={version && !blocked ? "default" : "outline"}
              className="h-auto min-h-9 max-w-full whitespace-normal pointer-coarse:min-h-11"
              disabled={pending || busy(enabled)}
              onClick={act}
            >
              {actionLabel(enabled, tr)}
            </Button>
          )}
        </div>
        {enabled && (
          <Label
            htmlFor={id}
            className="ui-row cursor-pointer flex-nowrap leading-5"
          >
            {enabled.platform === "android"
              ? tr("Download automatically on unmetered networks")
              : tr("Download updates automatically")}
            <Switch
              id={id}
              checked={enabled.automatic}
              disabled={pending}
              onCheckedChange={(value) =>
                send({ operation: "automatic", enabled: value })
              }
            />
          </Label>
        )}
      </div>
    </section>
  );
}
