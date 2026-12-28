import { useTranslation } from "@inf.codes/i18n";
import type { AndroidUpdate } from "@inf.codes/mobile-bridge";
import { androidUpdates } from "@inf.codes/mobile-bridge/page";
import { useSettings } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { CircleArrowUp } from "@inf.codes/ui/components/icons";
import { Label } from "@inf.codes/ui/components/label";
import { Switch } from "@inf.codes/ui/components/switch";
import { toast } from "@inf.codes/ui/components/toast";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { ActivityButton } from "../workbench/activity";

const preference = "inf.codes.automatic-updates";
const interval = 6 * 60 * 60 * 1000;

type Info = { current: string; ready: string | null };
type Snapshot = Info & {
  automatic: boolean;
  status:
    | "idle"
    | "checking"
    | "current"
    | "downloading"
    | "progress"
    | "verifying"
    | "ready"
    | "installing"
    | "checkFailed"
    | "downloadFailed"
    | "signatureFailed"
    | "installFailed";
  percent?: number;
};

let state: Snapshot | null = null;
const listeners = new Set<() => void>();

function publish(next: Snapshot) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function useUpdates() {
  const desktop = useSyncExternalStore(
    subscribe,
    () => state,
    () => null,
  );
  const android = useSyncExternalStore(
    androidUpdates.subscribe,
    androidUpdates.snapshot,
    () => null,
  );
  return { snapshot: android ?? desktop, android };
}

function busy({ status }: Snapshot | AndroidUpdate) {
  return [
    "checking",
    "downloading",
    "progress",
    "verifying",
    "installing",
  ].includes(status);
}

async function check() {
  if (!state || state.ready || busy(state)) return;
  publish({ ...state, status: "checking" });
  let active = true;
  try {
    const onProgress = new Channel<number | null>((percent) => {
      if (!active || !state) return;
      publish({
        ...state,
        status:
          percent === null
            ? "downloading"
            : percent === 100
              ? "verifying"
              : "progress",
        percent: percent ?? undefined,
      });
    });
    const ready = await invoke<string | null>("check_desktop_update", {
      onProgress,
    });
    publish({ ...state, ready, status: ready ? "ready" : "current" });
  } catch (error) {
    publish({
      ...state,
      status:
        error === "signature"
          ? "signatureFailed"
          : error === "download"
            ? "downloadFailed"
            : "checkFailed",
    });
  } finally {
    active = false;
  }
}

async function install(locale: string) {
  if (!state?.ready || busy(state)) return;
  publish({ ...state, status: "installing" });
  try {
    await invoke("install_desktop_update", { version: state.ready, locale });
    // The native command returns normally if the user chooses "Later".
    publish({ ...state, status: "ready" });
  } catch {
    publish({ ...state, status: "installFailed" });
  }
}

function setAutomatic(automatic: boolean) {
  if (!state) return;
  try {
    localStorage.setItem(preference, String(automatic));
  } catch {
    // The choice still applies to this session.
  }
  publish({ ...state, automatic });
  if (automatic) void check();
}

function watch() {
  if (
    !isTauri() ||
    window.top !== window ||
    document.documentElement.hasAttribute("data-mobile-app")
  )
    return;
  let stopped = false;
  const poll = () => {
    if (state?.automatic) void check();
  };
  const retry = () => {
    if (state?.status === "checkFailed" || state?.status === "downloadFailed")
      poll();
  };
  void invoke<Info | null>("desktop_update_info")
    .then((info) => {
      if (stopped || !info || state) return;
      let automatic = true;
      try {
        automatic = localStorage.getItem(preference) !== "false";
      } catch {
        // Use the default when storage is disabled.
      }
      publish({ ...info, automatic, status: info.ready ? "ready" : "idle" });
      poll();
    })
    .catch(() => {
      // A shell without the native updater has no update controls.
    });
  const timer = window.setInterval(poll, interval);
  window.addEventListener("online", retry);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    window.removeEventListener("online", retry);
  };
}

export function UpdateIndicator() {
  const { snapshot, android } = useUpdates();
  const { active, openSettings } = useSettings();
  const showingUpdate =
    !!android && active?.plugin === "settings" && active.id === "general";
  const { t, i18n } = useTranslation("settings");
  const ready = snapshot?.ready ?? android?.available;
  const title = t(android?.available ? "updates.newVersion" : "updates.ready", {
    version: ready,
  });
  const notice = ready && (android?.available ? `available-${ready}` : ready);
  const notified = useRef<string | null>(null);
  useEffect(watch, []);
  useEffect(() => {
    if (snapshot?.status === "installFailed" && !showingUpdate) {
      toast.add({
        id: "desktop-update-error",
        type: "error",
        title: t("updates.installFailed"),
      });
    } else {
      toast.close("desktop-update-error");
    }
  }, [snapshot?.status, showingUpdate, t]);
  useEffect(() => {
    if (!notice || showingUpdate) {
      toast.close("desktop-update");
      if (notice) notified.current = notice;
    } else if (notified.current !== notice) {
      notified.current = notice;
      toast.add({
        id: "desktop-update",
        title,
      });
    }
  }, [notice, showingUpdate, title]);
  if (!ready || !snapshot) return null;
  return (
    <ActivityButton
      icon={CircleArrowUp}
      label={title}
      disabled={snapshot.status === "installing"}
      onClick={() =>
        android
          ? openSettings("settings", "general")
          : void install(i18n.language)
      }
    />
  );
}

export function UpdateSettings() {
  const { snapshot, android } = useUpdates();
  const { t, i18n } = useTranslation("settings");
  const id = useId();
  if (!snapshot) return <p className="ui-hint">{t("updates.availability")}</p>;
  const { automatic, current, ready, status, percent } = snapshot;
  const available = android?.available;
  const version = ready ?? available;
  function act() {
    if (!android) return ready ? void install(i18n.language) : void check();
    if (ready)
      return androidUpdates.send({
        operation: status === "permission" ? "settings" : "install",
        version: ready,
      });
    if (available)
      return androidUpdates.send({ operation: "download", version: available });
    androidUpdates.send({ operation: "check" });
  }
  return (
    <section aria-label={t("updates.title")} className="ui-group">
      <div className="ui-row">
        <div className="min-w-0 flex-1 basis-44 text-sm">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <h4 className="font-medium">inf.codes {current}</h4>
            {version && (
              <a
                className="rounded-sm text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                href={`https://github.com/inf-codes/inf/releases/tag/v${version}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t("updates.notes")}
              </a>
            )}
          </div>
          <p
            role="status"
            aria-live={status === "progress" ? "off" : "polite"}
            className="text-muted-foreground text-(length:--text-ui)"
          >
            {status !== "idle" &&
              t(
                status === "available" && !automatic
                  ? "updates.newVersion"
                  : `updates.${status}`,
                { version, percent },
              )}
          </p>
        </div>
        <Button
          variant={version ? "default" : "outline"}
          className={android ? "min-h-11" : undefined}
          disabled={busy(snapshot)}
          onClick={act}
        >
          {status === "permission"
            ? t("updates.allow")
            : ready
              ? t(android ? "updates.installAndroid" : "updates.install")
              : available
                ? t("updates.download", {
                    size: Math.ceil((android?.size ?? 0) / 1048576),
                  })
                : t("updates.check")}
        </Button>
      </div>
      <Label
        htmlFor={id}
        className="ui-row cursor-pointer flex-nowrap leading-5"
      >
        {t(android ? "updates.automaticAndroid" : "updates.automatic")}
        <Switch
          id={id}
          checked={automatic}
          onCheckedChange={
            android
              ? (enabled) =>
                  androidUpdates.send({ operation: "automatic", enabled })
              : setAutomatic
          }
        />
      </Label>
    </section>
  );
}
