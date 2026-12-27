import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  isObject,
  type Json,
  type Plugin,
  type PluginContext,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { Input } from "@inf.codes/ui/components/input";
import { toast } from "@inf.codes/ui/components/toast";
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  KeyboardIcon,
  LoaderCircle,
  Monitor,
  PanelRightClose,
  RotateCw,
  Smartphone,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useComputers } from "../devices/display";
import { ActivityButton } from "../workbench/activity";
import { useWorkbench } from "../workbench/context";
import { Keyboard, Screen } from "./screen";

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
  const { selected, showPanel } = useWorkbench();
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
  const panel = useRef<HTMLElement>(null);

  return (
    <aside
      ref={panel}
      data-browser=""
      aria-label={t("title")}
      className="relative flex min-w-0 shrink-0 flex-col border-l bg-background has-[input[type=range]:focus-visible]:border-ring max-md:w-full! max-md:border-0 md:min-w-80 md:max-w-[max(320px,calc(100%_-_var(--list)_-_330px))]"
      style={{ width }}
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
        <select
          aria-label={t("machine")}
          value={node ?? ""}
          onChange={(e) => choose(e.target.value)}
          className="ml-auto h-9 min-w-0 max-w-[55%] truncate rounded-lg bg-transparent px-1 text-muted-foreground md:h-7"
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
        </select>
        <ActivityButton
          compact
          icon={PanelRightClose}
          label={t("collapse")}
          onClick={() => showPanel?.()}
        />
      </div>
      {current?.online ? (
        <Page
          key={JSON.stringify([node, id])}
          node={current.nodeId}
          id={id}
          dispatch={dispatch}
        />
      ) : (
        <p className="ui-empty m-auto p-4">
          {t(node ? "offline" : "unavailable")}
        </p>
      )}
    </aside>
  );
}

type Frame = {
  url: string;
  narrow: boolean;
  back: boolean;
  forward: boolean;
  blocked: boolean;
  image: string;
};

function Page({
  node,
  id,
  dispatch,
}: {
  node: string;
  id: string | null;
  dispatch: Dispatch;
}) {
  const { t } = useTranslation("browser");
  const [draft, setDraft] = useState<string>();
  const [frame, setFrame] = useState<Frame>();
  const [keyboard, toggleKeyboard] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [readFailed, setReadFailed] = useState(false);
  const [hidden, setHidden] = useState(document.hidden);
  const [retry, refresh] = useState(0);
  const activeUntil = useRef(0);
  const wake = useRef<(() => void) | null>(null);
  const inputs = useRef(Promise.resolve());
  const generation = useRef(0);

  useEffect(() => {
    const update = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  useEffect(() => {
    if (!id || hidden) return;
    let stopped = false,
      previous: string | null = null,
      image = "";
    let timer: number;
    async function read() {
      wake.current = null;
      try {
        const data = await dispatch(node, {
          plugin: "browser",
          action: "frame",
          payload: { id, previous },
        });
        if (stopped) return;
        if (!isObject(data)) throw Error();
        if (data.blocked && !data.digest) {
          setFrame({
            url: "",
            narrow: false,
            back: true,
            forward: false,
            blocked: true,
            image: "",
          });
          previous = null;
          image = "";
        } else {
          if (typeof data.digest !== "string" || typeof data.url !== "string")
            throw Error();
          if (typeof data.image === "string") image = data.image;
          if (!image) throw Error();
          previous = data.digest;
          setFrame({
            url: data.url,
            narrow: !!data.narrow,
            back: !!data.back,
            forward: !!data.forward,
            blocked: !!data.blocked,
            image,
          });
        }
        setReadFailed(false);
        timer = window.setTimeout(
          read,
          data.image || Date.now() < activeUntil.current ? 110 : 450,
        );
        wake.current = () => {
          window.clearTimeout(timer);
          void read();
        };
      } catch {
        if (!stopped) setReadFailed(true);
      }
    }
    void read();
    return () => {
      stopped = true;
      generation.current++;
      wake.current = null;
      window.clearTimeout(timer);
    };
  }, [dispatch, node, id, hidden, retry]);

  function send(event: Json) {
    if (!id || hidden || pending || readFailed) return;
    activeUntil.current = Date.now() + 1500;
    setError("");
    // Keep fast typing in order even when local RPC handlers run in parallel.
    // Discard pending gestures on disconnect or an ambiguous reply.
    const current = generation.current;
    inputs.current = inputs.current
      .then(async () => {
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
      <form
        className="flex shrink-0 items-center gap-1 border-b p-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          const raw = value.trim();
          const url = /^\d+$/.test(raw)
            ? `http://localhost:${raw}`
            : raw.includes("://")
              ? raw
              : `http://${raw}`;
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
      {id && (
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
            onClick={() => send({ type: "viewport", narrow: !frame?.narrow })}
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
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/40 [container-type:size]">
        {readFailed ? (
          <Button variant="outline" onClick={() => refresh((v) => v + 1)}>
            {t("retry")}
          </Button>
        ) : frame?.image ? (
          <Screen
            key={String(frame.narrow)}
            image={frame.image}
            narrow={frame.narrow}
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
            <Globe
              className="mx-auto size-8 text-muted-foreground"
              strokeWidth={1.4}
            />
            <p className="font-medium">{t("empty")}</p>
            <p className="text-sm text-muted-foreground">{t("hint")}</p>
          </div>
        )}
      </div>
      {keyboard && frame?.image && !readFailed && <Keyboard send={send} />}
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
