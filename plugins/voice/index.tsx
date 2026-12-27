import { useTranslation } from "@inf.codes/i18n";
import { type Dispatch, type Plugin, useRoute } from "@inf.codes/plugin-sdk";
import { VoiceNote } from "@inf.codes/ui/agents/voice-note";
import { Button } from "@inf.codes/ui/components/button";
import { X } from "lucide-react";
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

  if (state.phase === "error") {
    return (
      <div
        className="relative flex size-9 shrink-0 items-center justify-center sm:size-8"
        data-voice-open=""
      >
        <p
          role="alert"
          className="absolute right-0 bottom-full mb-1 flex min-h-10 w-[min(20rem,calc(100dvw-6rem),calc(100cqw-3.5rem))] items-center justify-end text-right text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]"
        >
          {t(`errors.${state.error}`)}
        </p>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-full rounded-full text-muted-foreground hover:text-foreground"
          aria-label={t("dismiss")}
          title={t("dismiss")}
          onClick={() => setState({ phase: "idle" })}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>
    );
  }

  return (
    <VoiceNote
      floating
      phase={state.phase}
      startedAt={state.phase === "recording" ? state.startedAt : undefined}
      statusLabel={
        state.phase === "idle" || state.phase === "recording"
          ? undefined
          : t(state.phase === "ready" ? "limit" : state.phase)
      }
      disabled={!nodeId || !online || locked}
      labels={{
        record: t(online ? "start" : "offline", { node: nodeId }),
        recording: t("recording"),
        discard: t(state.phase === "transcribing" ? "discard" : "cancel"),
        send: t(state.phase === "ready" ? "transcribe" : "stop", {
          node: nodeId,
        }),
      }}
      level={() => active.current?.level() ?? 0}
      onRecordStart={start}
      onDiscard={cancel}
      onSend={() => active.current?.stop()}
    />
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
  slot: "chat-composer.voice",
  Component: VoiceButton,
  contributions: { "settings.general": VoiceSettings },
} satisfies Plugin;
