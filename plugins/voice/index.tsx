import { useTranslation } from "@inf.codes/i18n";
import {
  type Dispatch,
  type Plugin,
  type PluginContext,
  useRoute,
  useSettings,
} from "@inf.codes/plugin-sdk";
import { VoiceNote } from "@inf.codes/ui/agents/voice-note";
import { Mic } from "@inf.codes/ui/components/icons";
import { toast } from "@inf.codes/ui/components/toast";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useChatComposer } from "../chats/model";
import { useComputers } from "../devices/display";
import { useWorkbench } from "../workbench/context";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import {
  installedModels,
  selectedLanguage,
  selectedModel,
  usePreference,
  useVoice,
} from "./preferences";
import { type CaptureState, VoiceSession, type VoiceTarget } from "./recording";
import { requestSetup, VoiceSettings } from "./settings";

function Capture({
  dispatch,
  target,
}: {
  dispatch: Dispatch;
  target: VoiceTarget | null;
}) {
  const { t } = useTranslation("voice");
  const { openSettings } = useSettings();
  const { chatVisible } = useWorkbench();
  const { nodeId, online, locked, voiceBusy, insert } = useChatComposer();
  const computer = useComputers();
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
  useLayoutEffect(() => {
    if (!busy) return;
    if (chatVisible === false || document.hidden) {
      cancel();
      return;
    }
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
  }, [busy, cancel, chatVisible]);

  function start() {
    if (
      active.current ||
      !nodeId ||
      !online ||
      locked ||
      document.hidden ||
      chatVisible === false
    )
      return;
    toast.close("voice-error");
    if (!target) {
      requestSetup(nodeId);
      openSettings("voice", "dictation");
      return;
    }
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
      target,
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
        record: t(!online ? "offline" : target ? "start" : "setup", {
          node: computer(nodeId).label,
        }),
        recording: t("recording"),
        discard: t(state.phase === "transcribing" ? "discard" : "cancel"),
        send: t(state.phase === "ready" ? "transcribe" : "stop", {
          node: computer(nodeId).label,
        }),
      }}
      level={() => active.current?.level() ?? 0}
      onRecordStart={start}
      onDiscard={cancel}
      onSend={() => active.current?.stop()}
    />
  );
}

function VoiceButton({ dispatch, state }: PluginContext) {
  const input = useVoice();
  const route = useRoute();
  const { nodeId, id, online } = useChatComposer();
  const preference = usePreference(nodeId);
  if (input === "off" || route !== "/") return null;
  const ready = installedModels(state.nodes[nodeId]?.snapshot?.plugins.voice);
  const model = selectedModel(ready, preference);
  const target: VoiceTarget | null =
    input === "codex"
      ? { mode: "codex" }
      : model
        ? {
            mode: "local",
            model,
            language: selectedLanguage(model, preference),
          }
        : null;
  // The session keeps the exact model chosen at start. The computer can
  // publish a missing/corrupt model before returning the transcription error.
  return (
    <Capture
      key={JSON.stringify([nodeId, id, online, input])}
      dispatch={dispatch}
      target={target}
    />
  );
}

export default {
  id: "voice",
  slot: "chat-composer.voice",
  Component: VoiceButton,
  settings: [
    {
      id: "dictation",
      order: 8,
      title: { ru: ru.title, en: en.title },
      icon: <Mic aria-hidden="true" />,
      Component: VoiceSettings,
    },
  ],
} satisfies Plugin;
