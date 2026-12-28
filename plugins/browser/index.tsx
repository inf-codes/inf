import { useTranslation } from "@inf.codes/i18n";
import {
  isObject,
  type Json,
  type Plugin,
  type PluginContext,
} from "@inf.codes/plugin-sdk";
import {
  Expand,
  Globe,
  PanelRightClose,
  Shrink,
} from "@inf.codes/ui/components/icons";
import { NativeSelect } from "@inf.codes/ui/components/native-select";
import { useLayoutEffect, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { inDeviceGroup } from "../devices/group";
import { groupScopes } from "../groups";
import { ActivityButton } from "../workbench/activity";
import { useWorkbench } from "../workbench/context";
import { LocalPage } from "./local";
import { Phone } from "./phone";

function Toggle() {
  const { t } = useTranslation("browser");
  const { rightPanel, showPanel } = useWorkbench();
  const active = rightPanel === "browser";
  return (
    <ActivityButton
      compact
      icon={Globe}
      label={t(active ? "hide" : "open")}
      onClick={() => showPanel?.(active ? undefined : "browser")}
    />
  );
}

function shareOf(value: Json | undefined) {
  const grant =
    isObject(value) && value.proxyVersion === 1 ? value.share : null;
  if (
    !isObject(grant) ||
    typeof grant.id !== "string" ||
    typeof grant.url !== "string"
  )
    return;
  return {
    id: grant.id,
    direct: grant.direct === true,
    url: grant.url,
    phone: typeof grant.phone === "string" ? grant.phone : undefined,
  };
}

function Panel({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("browser");
  const { selected, composerNode, showPanel, rightPanel } = useWorkbench();
  const computer = useComputers();
  const sources = state.plugins.get("browser") ?? [];
  const owner = selected?.nodeId ?? composerNode;
  const initial =
    sources.find((s) => s.nodeId === owner)?.nodeId ??
    sources.find((s) => s.online && shareOf(s.value))?.nodeId ??
    sources.find((s) => s.online)?.nodeId ??
    sources[0]?.nodeId;
  const [choice, choose] = useState(initial);
  const previous = useRef({ owner, visible: true });
  useLayoutEffect(() => {
    // Pin the visible selection through changes in presence or list order.
    // A different chat can provide a new default when the panel reopens.
    const visible = rightPanel === "browser";
    if (
      visible &&
      (choice === undefined ||
        (!previous.current.visible && owner !== previous.current.owner))
    )
      choose(initial);
    if (visible) previous.current.owner = owner;
    previous.current.visible = visible;
  }, [rightPanel, owner, initial, choice]);
  const node = state.local ?? choice ?? initial;
  const current = sources.find((s) => s.nodeId === node);
  const grant = shareOf(current?.value);
  const [width, resize] = useState(() =>
    Math.max(320, Math.round(window.innerWidth * 0.43)),
  );
  const [expanded, expand] = useState(false);
  const panel = useRef<HTMLElement>(null);

  return (
    <aside
      ref={panel}
      data-browser=""
      data-expanded={expanded}
      aria-label={t("title")}
      className="relative flex min-w-0 shrink-0 flex-col border-l bg-background has-[input[type=range]:focus-visible]:border-ring max-md:w-full! max-md:border-0 md:min-w-80 md:max-w-[max(320px,calc(100%_-_var(--list)_-_330px))]"
      style={{ width: expanded ? "100%" : width }}
    >
      <input
        type="range"
        min={320}
        max={Math.max(320, window.innerWidth)}
        value={width}
        aria-label={t("resize")}
        className="absolute -left-1 z-10 h-full w-2 touch-none cursor-col-resize opacity-0 max-md:hidden"
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            resize(
              Math.max(
                320,
                (panel.current?.clientWidth ?? width) +
                  (e.key === "ArrowLeft" ? 20 : -20),
              ),
            );
          }
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (panel.current && e.currentTarget.hasPointerCapture(e.pointerId))
            resize(
              Math.max(
                320,
                Math.round(
                  panel.current.getBoundingClientRect().right - e.clientX,
                ),
              ),
            );
        }}
        onChange={(e) => resize(e.currentTarget.valueAsNumber)}
      />
      <div className="flex shrink-0 items-center gap-2 border-b bg-sidebar px-2 py-1">
        <Globe
          className="ml-1 size-4 text-muted-foreground"
          aria-hidden="true"
        />
        <span className="font-medium">{t("title")}</span>
        {state.local ? (
          <span className="ml-auto truncate text-xs text-muted-foreground">
            {computer(state.local).label}
          </span>
        ) : (
          <NativeSelect
            aria-label={t("machine")}
            value={node ?? ""}
            onChange={(e) => choose(e.target.value)}
            className="ml-auto min-w-0 max-w-[55%] text-muted-foreground [&_select]:h-9 [&_select]:truncate [&_select]:border-0 [&_select]:bg-transparent [&_select]:pr-6 [&_select]:pl-1 md:[&_select]:h-7 [&_svg]:right-1"
          >
            {node && !current && (
              <option value={node}>{computer(node).label}</option>
            )}
            {sources.map((s) => (
              <option key={s.nodeId} value={s.nodeId}>
                {computer(s.nodeId).label}
                {s.online ? "" : ` · ${t("offline")}`}
              </option>
            ))}
          </NativeSelect>
        )}
        <div className="hidden md:block">
          <ActivityButton
            compact
            icon={expanded ? Shrink : Expand}
            label={t(expanded ? "restore" : "expand")}
            onClick={() => expand(!expanded)}
          />
        </div>
        <ActivityButton
          compact
          icon={PanelRightClose}
          label={t("collapse")}
          onClick={() => showPanel?.()}
        />
      </div>
      {state.local ? (
        <LocalPage
          node={state.local}
          dispatch={dispatch}
          devices={state.devices}
          profiles={state.nodes[state.local]?.snapshot?.plugins.devices}
          share={grant?.phone ? { ...grant, phone: grant.phone } : undefined}
        />
      ) : (
        <Phone
          key={JSON.stringify([state.phoneId, groupScopes(state)(node ?? "")])}
          state={state}
          dispatch={dispatch}
          node={node}
          supported={
            isObject(current?.value) && current.value.proxyVersion === 1
          }
          grant={grant}
        />
      )}
    </aside>
  );
}

export default {
  id: "browser",
  optional: true,
  slot: "workbench.right",
  Component: inDeviceGroup(Panel),
  contributions: { "workbench.tools": Toggle },
} satisfies Plugin;
