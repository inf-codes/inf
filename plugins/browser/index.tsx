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
  ArrowRight,
  Expand,
  Globe,
  PanelRightClose,
  Shrink,
} from "@inf.codes/ui/components/icons";
import { NativeSelect } from "@inf.codes/ui/components/native-select";
import { useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { ActivityButton } from "../workbench/activity";
import { useWorkbench } from "../workbench/context";
import { LocalPage } from "./local";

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
    url: grant.url,
    phone: typeof grant.phone === "string" ? grant.phone : undefined,
  };
}

function Panel({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("browser");
  const { selected, showPanel } = useWorkbench();
  const computer = useComputers();
  const sources = state.plugins.get("browser") ?? [];
  const [choice, choose] = useState(
    () =>
      sources.find((s) => s.online && shareOf(s.value))?.nodeId ??
      sources.find((s) => s.online && s.nodeId === selected?.nodeId)?.nodeId ??
      sources.find((s) => s.online)?.nodeId ??
      sources[0]?.nodeId,
  );
  const node = state.local ?? choice ?? sources[0]?.nodeId;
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
      {!current?.online ? (
        <p className="m-auto p-4 text-center text-sm text-muted-foreground">
          {t(node ? "offline" : "unavailable")}
        </p>
      ) : state.local ? (
        <LocalPage
          node={state.local}
          dispatch={dispatch}
          devices={state.devices}
          profiles={state.nodes[state.local]?.snapshot?.plugins.devices}
          share={grant?.phone ? { ...grant, phone: grant.phone } : undefined}
        />
      ) : (
        <Phone
          key={JSON.stringify([node, grant?.id])}
          dispatch={dispatch}
          node={current.nodeId}
          supported={
            isObject(current.value) && current.value.proxyVersion === 1
          }
          grant={grant}
        />
      )}
    </aside>
  );
}

function Phone({
  dispatch,
  node,
  supported,
  grant,
}: {
  dispatch: Dispatch;
  node: string;
  supported: boolean;
  grant: ReturnType<typeof shareOf>;
}) {
  const { t } = useTranslation("browser");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function open() {
    if (!grant || pending) return;
    setPending(true);
    setFailed(false);
    try {
      await dispatch(node, {
        plugin: "browser",
        action: "preview",
        payload: grant.id,
      });
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="m-auto flex w-full max-w-sm flex-col items-center gap-3 px-6 py-4 text-center">
      <Globe className="size-8 text-muted-foreground" />
      {grant ? (
        <>
          <p className="max-w-full select-text break-all font-medium">
            {grant.url}
          </p>
          <p className="text-sm text-muted-foreground">{t("separate")}</p>
          <Button size="lg" disabled={pending} onClick={open}>
            {t("preview")} <ArrowRight />
          </Button>
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              {t("launch")}
            </p>
          )}
        </>
      ) : (
        <>
          <p className="font-medium">
            {t(supported ? "empty" : "updateComputer")}
          </p>
          <p className="text-sm text-muted-foreground">
            {t(supported ? "phoneHint" : "versionHint")}
          </p>
        </>
      )}
    </div>
  );
}

export default {
  id: "browser",
  optional: true,
  slot: "workbench.right",
  Component: Panel,
  contributions: { "workbench.tools": Toggle },
} satisfies Plugin;
