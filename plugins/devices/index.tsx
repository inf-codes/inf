import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type NetworkView,
  type Plugin,
  type PluginContext,
  useSettings,
} from "@inf.codes/plugin-sdk";
import { Badge } from "@inf.codes/ui/components/badge";
import { Button } from "@inf.codes/ui/components/button";
import { MonitorSmartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { ActivityButton } from "../workbench/activity";
import { computerDisplay, phoneDisplay } from "./display";
import { EditDevice } from "./edit-device";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { Phones } from "./phones";

export function devices({ nodes, local }: NetworkView) {
  return Object.entries(nodes)
    .map(([id, node]) => {
      const info = node.snapshot?.plugins.node;
      const system = isObject(info)
        ? [info.platform, info.arch]
            .filter((s): s is string => typeof s === "string")
            .join(" · ")
        : "";
      return {
        id,
        profile: computerDisplay(id, node),
        customizable: isObject(node.snapshot?.plugins.devices),
        system,
        online: node.online,
        desktop: isObject(node.snapshot?.plugins.window),
        local: local === id,
      };
    })
    .sort(
      (a, b) =>
        Number(b.local) - Number(a.local) ||
        Number(b.online) - Number(a.online) ||
        a.id.localeCompare(b.id),
    );
}

function Machine({
  device,
  dispatch,
}: {
  device: ReturnType<typeof devices>[number];
  dispatch: Dispatch;
}) {
  const { t } = useTranslation("devices");
  const { id, online, desktop, local, system, profile } = device;
  const [busy, setBusy] = useState<"ping" | "focus" | null>(null);
  const [result, setResult] = useState<
    number | "focused" | "unknown" | "failed" | null
  >(null);
  async function send(operation: "ping" | "focus") {
    if (busy || !online) return;
    setBusy(operation);
    setResult(null);
    const started = performance.now();
    try {
      const response = await dispatch(
        id,
        operation === "ping"
          ? { plugin: "node", action: "ping" }
          : { plugin: "window", action: "focus" },
      );
      if (operation === "ping" && (!isObject(response) || response.id !== id))
        throw new Error("Identity mismatch");
      setResult(
        operation === "ping"
          ? Math.round(performance.now() - started)
          : "focused",
      );
    } catch (reason) {
      setResult(
        operation === "focus" && reason === "outcome_unknown"
          ? "unknown"
          : "failed",
      );
    } finally {
      setBusy(null);
    }
  }
  const { Icon } = profile;
  return (
    <li className="flex flex-col gap-3 py-4">
      <div className="flex items-center gap-3">
        <Icon
          className="size-[18px] shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p
            className="text-sm font-medium [overflow-wrap:anywhere]"
            dir="auto"
          >
            {profile.label}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {[
              profile.label !== id ? id : null,
              local ? t("local") : null,
              system,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <Badge variant={online ? "secondary" : "outline"}>
          <span
            className={
              online
                ? "size-1.5 rounded-full bg-[var(--online)]"
                : "size-1.5 rounded-full border border-muted-foreground"
            }
          />
          {t(online ? "online" : "offline")}
        </Badge>
        {device.customizable && (
          <EditDevice
            device={profile}
            target={id}
            action="profile"
            dispatch={dispatch}
            online={online}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-2 sm:pl-7">
        <Button
          className="min-h-10 sm:min-h-8"
          variant="outline"
          disabled={busy !== null || !online}
          onClick={() => send("ping")}
        >
          {t(busy === "ping" ? "waiting" : "ping")}
        </Button>
        {desktop && (
          <Button
            className="min-h-10 sm:min-h-8"
            variant="outline"
            disabled={busy !== null || !online}
            onClick={() => send("focus")}
          >
            {t(busy === "focus" ? "waiting" : "focus")}
          </Button>
        )}
      </div>
      <p
        className="text-xs text-muted-foreground empty:hidden sm:pl-7"
        role="status"
      >
        {typeof result === "number"
          ? t("latency", { time: result })
          : result && t(result)}
      </p>
    </li>
  );
}

function Page({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("devices");
  const list = devices(state);
  const phoneId = state.phoneId;
  return (
    <>
      <p className="ui-hint md:-mt-3">
        {t(!list.length ? "pair" : phoneId ? "mobileHint" : "hint")}
      </p>
      <ul className="ui-group">
        {list.map((device) => (
          <Machine key={device.id} device={device} dispatch={dispatch} />
        ))}
      </ul>
      {state.local && (
        <Phones
          key={state.local}
          local={state.local}
          canPairPhone={state.canPairPhone}
          devices={state.devices}
          profiles={state.nodes[state.local]?.snapshot?.plugins.devices}
          dispatch={dispatch}
        />
      )}
      {phoneId && (
        <section className="space-y-3">
          <h3 className="ui-heading">{t("thisPhone")}</h3>
          <ul className="ui-group">
            {list.map(({ id, online, profile, customizable }) => {
              const phone = phoneDisplay(
                phoneId,
                state.nodes[id].snapshot?.plugins.devices,
              );
              return (
                <li key={id} className="flex items-center gap-3 py-3">
                  <phone.Icon
                    className="size-[18px] shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p
                      className="text-sm font-medium [overflow-wrap:anywhere]"
                      dir="auto"
                    >
                      {phone.label}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[
                        phone.label !== phone.id ? phone.id : null,
                        list.length > 1 ? profile.fullName : profile.label,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  {customizable && (
                    <EditDevice
                      device={phone}
                      target={id}
                      action="ownPhone"
                      dispatch={dispatch}
                      online={online}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {typeof document !== "undefined" &&
        document.documentElement.hasAttribute("data-mobile-app") && (
          <Button
            className="min-h-10"
            variant="outline"
            onClick={() =>
              window.dispatchEvent(new Event("inf-mobile-settings"))
            }
          >
            {t("managePairing")}
          </Button>
        )}
    </>
  );
}
function Devices() {
  const { t } = useTranslation("devices");
  const { active, openSettings } = useSettings();
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        !event.isComposing &&
        !event.defaultPrevented &&
        event.code === "KeyD" &&
        !document.querySelector('[role="dialog"]')
      ) {
        event.preventDefault();
        openSettings("devices", "machines");
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [openSettings]);
  return (
    <ActivityButton
      icon={MonitorSmartphone}
      label={t("title")}
      active={active?.plugin === "devices"}
      onClick={() => openSettings("devices", "machines")}
    />
  );
}
export default {
  id: "devices",
  slot: "activityBar",
  Component: Devices,
  settings: [
    {
      id: "machines",
      order: 2,
      title: { ru: ru.title, en: en.title },
      icon: <MonitorSmartphone aria-hidden="true" />,
      Component: Page,
    },
  ],
} satisfies Plugin;
