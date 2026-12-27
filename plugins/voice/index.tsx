import { useTranslation } from "@inf.codes/i18n";
import { type Dispatch, type Plugin, useRoute } from "@inf.codes/plugin-sdk";
import { VoiceNote } from "@inf.codes/ui/agents/voice-note";
import { toast } from "@inf.codes/ui/components/toast";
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
  const [state, setState] = useState<Exclude<CaptureState, { phase: "error" }>>(
    { phase: "idle" },
  );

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

  const busy = state.phase !== "idle";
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
    toast.close("voice-error");
    const session = new VoiceSession(
      nodeId,
      dispatch,
      (next) => {
        if (active.current !== session) return;
        if (next.phase === "error") {
          toast.add({
            id: "voice-error",
            type: "error",
            title: t(`errors.${next.error}`),
            priority: "high",
          });
          setState({ phase: "idle" });
        } else {
          setState(next);
        }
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

  return (
    <VoiceNote
      inComposer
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
