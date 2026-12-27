import { useTranslation } from "@inf.codes/i18n";
import { type Dispatch, type Plugin, useRoute } from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { AudioLines, LoaderCircle, Mic, Square, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useChatComposer } from "../chats/model";
import { type CaptureState, VoiceSession } from "./recording";
import { useVoice, VoiceSettings } from "./settings";

function Timer({ startedAt }: { startedAt: number }) {
  const { t } = useTranslation("voice");
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setSeconds(Math.floor((performance.now() - startedAt) / 1000));
    }, 500);
    return () => clearInterval(timer);
  }, [startedAt]);
  return (
    <span
      role="timer"
      aria-label={t("recording")}
      className="flex items-center gap-1.5 text-xs tabular-nums"
    >
      <span
        className="size-1.5 rounded-full bg-current motion-safe:animate-pulse"
        aria-hidden="true"
      />
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

const iconButton =
  "size-9 shrink-0 text-muted-foreground hover:text-foreground sm:size-8";

function Capture({ dispatch }: { dispatch: Dispatch }) {
  const { t } = useTranslation("voice");
  const { nodeId, online, locked, voiceBusy, insert } = useChatComposer();
  const active = useRef<VoiceSession | null>(null);
  const append = useRef(insert);
  const [state, setState] = useState<CaptureState>({ phase: "idle" });

  useLayoutEffect(() => {
    append.current = insert;
  }, [insert]);
  const cancel = useCallback(() => active.current?.cancel(), []);
  useLayoutEffect(
    () => () => {
      const recording = active.current;
      if (!recording) return;
      active.current = null;
      recording.cancel();
      voiceBusy(false);
    },
    [voiceBusy],
  );

  const busy = state.phase !== "idle" && state.phase !== "error";
  useEffect(() => {
    if (!busy) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) cancel();
    };
    const hidden = () => {
      if (document.hidden) cancel();
    };
    window.addEventListener("keydown", handleKey);
    window.addEventListener("pagehide", cancel);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("pagehide", cancel);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [busy, cancel]);

  function start() {
    if (active.current || !nodeId || !online || locked) return;
    const session = new VoiceSession(
      nodeId,
      dispatch,
      (next) => {
        if (active.current !== session) return;
        setState(next);
        if (next.phase === "idle" || next.phase === "error") {
          active.current = null;
          voiceBusy(false);
        }
      },
      (text) => {
        if (active.current === session) append.current(text);
      },
    );
    active.current = session;
    voiceBusy(true);
    void session.start();
  }

  if (state.phase === "idle") {
    const label = t(online ? "start" : "offline", { node: nodeId });
    return (
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className={iconButton}
        disabled={!nodeId || !online || locked}
        aria-label={label}
        title={label}
        onClick={start}
      >
        <Mic className="size-4" aria-hidden="true" />
      </Button>
    );
  }
  if (state.phase === "error")
    return (
      <div className="flex min-w-0 max-w-[min(60vw,18rem)] items-center gap-1">
        <p role="alert" className="text-xs [overflow-wrap:anywhere]">
          {t(`errors.${state.error}`)}
        </p>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className={iconButton}
          aria-label={t("dismiss")}
          title={t("dismiss")}
          onClick={() => setState({ phase: "idle" })}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>
    );

  const label = t(state.phase === "transcribing" ? "discard" : "cancel");
  const finish = t(state.phase === "ready" ? "transcribe" : "stop", {
    node: nodeId,
  });
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className={iconButton}
        aria-label={label}
        title={label}
        onClick={cancel}
      >
        <X className="size-4" aria-hidden="true" />
      </Button>
      {state.phase === "recording" || state.phase === "ready" ? (
        <>
          {state.phase === "recording" ? (
            <Timer startedAt={state.startedAt} />
          ) : (
            <span className="text-xs">{t("limit")}</span>
          )}
          <Button
            type="button"
            size="icon"
            variant="secondary"
            className="size-9 sm:size-8"
            aria-label={finish}
            title={finish}
            onClick={() => active.current?.stop()}
          >
            {state.phase === "recording" ? (
              <Square className="size-3.5 fill-current" aria-hidden="true" />
            ) : (
              <AudioLines className="size-4" aria-hidden="true" />
            )}
          </Button>
        </>
      ) : (
        <span
          role="status"
          className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground"
        >
          <LoaderCircle
            aria-hidden="true"
            className="size-4 motion-safe:animate-spin"
          />
          <span className="max-sm:sr-only">{t(state.phase)}</span>
        </span>
      )}
    </div>
  );
}

function VoiceButton({ dispatch }: { dispatch: Dispatch }) {
  const input = useVoice();
  const route = useRoute();
  const { nodeId, id, online } = useChatComposer();
  if (input === "off" || route !== "/") return null;
  return (
    <Capture key={JSON.stringify([nodeId, id, online])} dispatch={dispatch} />
  );
}

export default {
  id: "voice",
  slot: "chats.voice",
  Component: VoiceButton,
  contributions: { "settings.general": VoiceSettings },
} satisfies Plugin;
