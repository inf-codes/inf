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
  ArrowLeft,
  ArrowRight,
  Expand,
  Globe,
  Keyboard as KeyboardIcon,
  LoaderCircle,
  Monitor,
  PanelRightClose,
  RotateCw,
  Shrink,
  Smartphone,
  X,
} from "@inf.codes/ui/components/icons";
import { Input } from "@inf.codes/ui/components/input";
import { NativeSelect } from "@inf.codes/ui/components/native-select";
import { toast } from "@inf.codes/ui/components/toast";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { ActivityButton } from "../workbench/activity";
import { useWorkbench } from "../workbench/context";
import { address, LocalPage } from "./local";
import { Keyboard, Screen } from "./screen";
import { useStream } from "./stream";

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

function Panel({ state, dispatch }: PluginContext) {
  const { t } = useTranslation("browser");
  const { selected, showPanel, rightPanel } = useWorkbench();
  const computer = useComputers();
  const sources = state.plugins.get("browser") ?? [];
  const [node, choose] = useState(() => {
    const current = selected?.nodeId ?? state.local;
    return (
      sources.find((s) => s.nodeId === current && s.online) ??
      sources.find((s) => s.online && isObject(s.value) && s.value.id) ??
      sources.find((s) => s.online) ??
      sources[0]
    )?.nodeId;
  });
  const current = sources.find((s) => s.nodeId === node);
  const id =
    isObject(current?.value) && typeof current.value.id === "string"
      ? current.value.id
      : null;
  const [width, resize] = useState(() =>
    Math.max(320, Math.round(window.innerWidth * 0.43)),
  );
  const controller = isObject(current?.value) ? current.value.controller : null;
  const onPhone = state.local == null;
  const readOnly = onPhone ? controller === "computer" : controller === "phone";
  const [changing, changeControl] = useState(false);
  async function transfer() {
    if (!node || !id || changing || onPhone) return;
    changeControl(true);
    try {
      await dispatch(node, {
        plugin: "browser",
        action: "input",
        payload: { id, event: { type: "control", phone: !readOnly } },
      });
      setShared(true);
    } catch (reason) {
      toast.add({
        type: "error",
        title: t(reason === "outcome_unknown" ? "uncertain" : "failed"),
      });
    } finally {
      changeControl(false);
    }
  }
  const [shared, setShared] = useState(false);
  const local = current?.nodeId === state.local;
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
        <NativeSelect
          aria-label={t("machine")}
          value={node ?? ""}
          onChange={(e) => {
            setShared(false);
            choose(e.target.value);
          }}
          className="ml-auto min-w-0 max-w-[55%] text-muted-foreground [&_select]:h-9 [&_select]:truncate [&_select]:border-0 [&_select]:bg-transparent [&_select]:pr-6 [&_select]:pl-1 md:[&_select]:h-7 [&_svg]:right-1"
        >
          {node && !current && (
            <option value={node}>{computer(node).label}</option>
          )}
          {!node && (
            <option value="" disabled>
              {t("machine")}
            </option>
          )}
          {sources.map((s) => (
            <option key={s.nodeId} value={s.nodeId}>
              {computer(s.nodeId).label}
              {s.online ? "" : ` · ${t("offline")}`}
            </option>
          ))}
        </NativeSelect>
        {local && shared && (
          <ActivityButton
            compact
            icon={Monitor}
            label={t("local")}
            onClick={() => setShared(false)}
          />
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
      {id &&
        current?.online &&
        (readOnly || (!onPhone && (shared || controller === "computer"))) && (
          <div className="flex shrink-0 items-center gap-2 border-b bg-muted/40 px-2 py-1 text-xs">
            {controller === "phone" ? (
              <Smartphone className="size-4 shrink-0" />
            ) : (
              <Monitor className="size-4 shrink-0" />
            )}
            <span role="status" className="flex-1">
              {t(
                controller === "phone"
                  ? "phoneControl"
                  : controller === "computer"
                    ? "pcControl"
                    : "shared",
              )}
            </span>
            {!onPhone && (
              <Button
                size="sm"
                variant="outline"
                disabled={changing}
                onClick={transfer}
              >
                {t(readOnly ? "take" : "release")}
              </Button>
            )}
          </div>
        )}
      {local && current?.online && (
        <div className={shared ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
          <LocalPage
            node={current.nodeId}
            id={id}
            dispatch={dispatch}
            showShared={() => setShared(true)}
          />
        </div>
      )}
      {current?.online ? (
        rightPanel === "browser" &&
        (!local || shared) && (
          <Page
            key={JSON.stringify([node, id, readOnly])}
            readOnly={readOnly}
            node={current.nodeId}
            id={id}
            dispatch={dispatch}
          />
        )
      ) : (
        <p className="ui-empty m-auto p-4">
          {t(node ? "offline" : "unavailable")}
        </p>
      )}
    </aside>
  );
}

function Page({
  readOnly,
  node,
  id,
  dispatch,
}: {
  readOnly: boolean;
  node: string;
  id: string | null;
  dispatch: Dispatch;
}) {
  const { t } = useTranslation("browser");
  const [draft, setDraft] = useState<string>();
  const [keyboard, toggleKeyboard] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState(document.hidden);
  const { frame, canvas, generation, readFailed, refresh, wake } = useStream(
    dispatch,
    node,
    id,
    hidden,
  );
  const viewport = useRef<HTMLDivElement>(null);
  const inputs = useRef(Promise.resolve());
  const queuedScroll = useRef<{
    type: "scroll";
    x: number;
    y: number;
    dx: number;
    dy: number;
  } | null>(null);

  useEffect(() => {
    const update = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  function fit(narrow: boolean) {
    const rect = viewport.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
    if (frame?.stream) {
      const ratio = Math.max(0.1, Math.min(10, rect.width / rect.height));
      if (
        frame.narrow === narrow &&
        Math.abs(frame.width / frame.height / ratio - 1) < 0.002
      )
        return;
      send({ type: "viewport", narrow, ratio });
    } else send({ type: "viewport", narrow });
  }
  // A rotation and a width toggle can land in the same round trip.
  const requestedWidth = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (frame?.narrow === requestedWidth.current)
      requestedWidth.current = undefined;
  }, [frame?.narrow]);
  const onResize = useEffectEvent(() =>
    fit(requestedWidth.current ?? !!frame?.narrow),
  );
  useEffect(() => {
    if (readOnly || !frame?.stream || hidden || readFailed || !viewport.current)
      return;
    let timer: number;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(onResize, 90);
    });
    observer.observe(viewport.current);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [readOnly, frame?.stream, hidden, readFailed]);

  function send(event: Json) {
    if (readOnly || !id || hidden || pending || readFailed) return;
    if (isObject(event) && event.type === "scroll") {
      const delta = queuedScroll.current;
      if (delta) {
        const clamp = (n: number) => Math.min(4096, Math.max(-4096, n));
        delta.dx = clamp(delta.dx + Number(event.dx));
        delta.dy = clamp(delta.dy + Number(event.dy));
        return;
      }
      queuedScroll.current = event as NonNullable<typeof queuedScroll.current>;
    } else queuedScroll.current = null;
    setError("");
    // Keep fast typing in order even when local RPC handlers run in parallel.
    // Discard pending gestures on disconnect or an ambiguous reply.
    const current = generation.current;
    inputs.current = inputs.current
      .then(async () => {
        if (queuedScroll.current === event) queuedScroll.current = null;
        if (current !== generation.current) return;
        await dispatch(node, {
          plugin: "browser",
          action: "input",
          payload: { id, event },
        });
        if (current === generation.current) wake.current?.();
      })
      .catch((reason) => {
        if (current !== generation.current) return;
        generation.current++;
        requestedWidth.current = undefined;
        toast.add({
          type: "error",
          title: t(
            reason === "outcome_unknown"
              ? "uncertain"
              : reason === "invalid_payload"
                ? "invalid"
                : "failed",
          ),
        });
      });
  }

  async function change(action: "open" | "close", url?: string) {
    if (pending) return;
    if (action === "close") generation.current++;
    setError("");
    setPending(true);
    try {
      await dispatch(node, {
        plugin: "browser",
        action,
        payload:
          action === "open"
            ? { url: url ?? "", narrow: window.innerWidth < 768 }
            : { id },
      });
    } catch (reason) {
      setError(
        t(
          reason === "outcome_unknown"
            ? "uncertain"
            : reason === "invalid_payload"
              ? "invalid"
              : action === "open"
                ? "launch"
                : "failed",
        ),
      );
    } finally {
      setPending(false);
    }
  }
  const value = draft ?? frame?.url ?? "";
  return (
    <>
      {!readOnly && (
        <form
          className="flex shrink-0 items-center gap-1 border-b p-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const url = address(value);
            if (id) {
              send({ type: "navigate", url });
              setDraft(undefined);
            } else void change("open", url);
          }}
        >
          <Input
            value={value}
            onChange={(e) => setDraft(e.target.value)}
            aria-label={t("address")}
            placeholder="localhost:3000"
            onFocus={(e) => e.target.select()}
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            inputMode="url"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setDraft(undefined);
                e.currentTarget.blur();
              }
            }}
          />
          <Button
            type="submit"
            variant={id ? "ghost" : "default"}
            size={id ? "icon" : "sm"}
            disabled={pending || !value.trim() || readFailed}
            aria-label={t("go")}
          >
            {pending ? (
              <LoaderCircle className="animate-spin" />
            ) : id ? (
              <ArrowRight />
            ) : (
              t("go")
            )}
          </Button>
        </form>
      )}
      {id && !readOnly && (
        <div className="flex shrink-0 items-center gap-0.5 border-b px-1 py-1">
          <ActivityButton
            compact
            icon={ArrowLeft}
            label={t("back")}
            disabled={!frame?.back}
            onClick={() => send({ type: "back" })}
          />
          <ActivityButton
            compact
            icon={ArrowRight}
            label={t("forward")}
            disabled={!frame?.forward}
            onClick={() => send({ type: "forward" })}
          />
          <ActivityButton
            compact
            icon={RotateCw}
            label={t("reload")}
            onClick={() => send({ type: "reload" })}
          />
          <span className="flex-1" />
          <ActivityButton
            compact
            icon={frame?.narrow ? Monitor : Smartphone}
            label={t(frame?.narrow ? "desktop" : "mobile")}
            onClick={() => {
              requestedWidth.current = !frame?.narrow;
              fit(requestedWidth.current);
            }}
          />
          <ActivityButton
            compact
            icon={KeyboardIcon}
            label={t("keyboard")}
            onClick={() => toggleKeyboard((v) => !v)}
          />
          <ActivityButton
            compact
            icon={X}
            label={t("close")}
            onClick={() => void change("close")}
            disabled={pending}
          />
        </div>
      )}
      {(error || frame?.blocked) && (
        <p role="alert" className="p-2 text-center text-xs text-destructive">
          {error || t("blocked")}
        </p>
      )}
      <div
        inert={readOnly && !readFailed}
        ref={viewport}
        className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/40 [container-type:size]"
      >
        {readFailed ? (
          <Button variant="outline" onClick={() => refresh((v) => v + 1)}>
            {t("retry")}
          </Button>
        ) : frame?.ready ? (
          <Screen
            key={`${frame.width}x${frame.height}`}
            width={frame.width}
            height={frame.height}
            canvas={canvas}
            send={send}
          />
        ) : id || pending ? (
          !frame?.blocked && (
            <LoaderCircle
              aria-label={t("loading")}
              className="size-5 animate-spin text-muted-foreground"
            />
          )
        ) : (
          <div className="max-w-80 space-y-3 px-5 text-center">
            <Globe className="mx-auto size-8 text-muted-foreground" />
            <p className="font-medium">{t("empty")}</p>
            <p className="text-sm text-muted-foreground">{t("hint")}</p>
          </div>
        )}
      </div>
      {keyboard && frame?.ready && !readFailed && <Keyboard send={send} />}
    </>
  );
}

export default {
  id: "browser",
  optional: true,
  slot: "workbench.right",
  Component: Panel,
  contributions: { "workbench.tools": Toggle },
} satisfies Plugin;
