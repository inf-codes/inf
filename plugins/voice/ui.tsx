import microphone from "@iconify-icons/ph/microphone";
import { defineView, useArea, useCore } from "@inf.codes/ui-runtime";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useVoiceLabels } from "./i18n";
import { useModels } from "./models";
import { selectedModel, usePreference, useVoice } from "./preferences";
import { type CaptureState, VoiceSession, type VoiceTarget } from "./recording";
import { VoiceSettings } from "./settings";
import { VoiceNote } from "./voice-note";

type Composer = {
  draftKey: string;
  locked: boolean;
  voiceBusy: (busy: boolean) => void;
  insert: (spoken: string) => void;
  report: (message: string) => void;
};

function Capture({
  composer,
  node,
  mode,
  page,
}: {
  composer: Composer;
  node: string;
  mode: "local" | "codex";
  page: string;
}) {
  const t = useVoiceLabels();
  const { query, selected } = useCore();
  const { voiceBusy, locked } = composer;
  const screens = useArea("workbench.pages/v1");
  const settings = useArea("settings.pages/v1");
  const preference = usePreference(node);
  const { models, refresh } = useModels(
    mode === "local" ? "composer" : undefined,
    preference.model,
  );
  const model = selectedModel(models, preference);
  const target: VoiceTarget | null =
    mode === "codex"
      ? { mode: "codex" }
      : model
        ? { mode: "local", model, language: preference.language }
        : null;
  const label = selected ?? t("thisComputer");
  const active = useRef<VoiceSession | null>(null);
  const latest = useRef(composer);
  const [state, setState] = useState<Exclude<CaptureState, { phase: "error" }>>(
    { phase: "idle" },
  );

  useLayoutEffect(() => {
    latest.current = composer;
  }, [composer]);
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
    if (document.hidden || locked) {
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
  }, [busy, cancel, locked]);

  function start() {
    if (active.current || locked || document.hidden) return;
    if (!target) {
      if (settings.canOpen(page) && screens.canOpen("inf.settings/settings")) {
        settings.open(page);
        screens.open("inf.settings/settings");
      } else composer.report(t("errors.model_missing"));
      return;
    }
    const session = new VoiceSession(
      query,
      (next) => {
        if (active.current !== session) return;
        if (next.phase === "error") {
          latest.current.report(t(`errors.${next.error}`));
          if (next.error === "model_missing" || next.error === "model_invalid")
            refresh();
          setState({ phase: "idle" });
        } else setState(next);
        if (next.phase === "idle" || next.phase === "error") {
          active.current = null;
          voiceBusy(false);
        }
      },
      (text) => {
        if (active.current === session) latest.current.insert(text);
      },
      target,
    );
    active.current = session;
    voiceBusy(true);
    void session.start();
  }

  return (
    <VoiceNote
      state={state}
      statusLabel={
        state.phase === "idle" || state.phase === "recording"
          ? undefined
          : t(state.phase === "ready" ? "limit" : state.phase)
      }
      disabled={locked || (mode === "local" && models === undefined)}
      labels={{
        record: t(target ? "start" : "setup", { node: label }),
        recording: t("recording"),
        discard: t(state.phase === "transcribing" ? "discard" : "cancel"),
        send: t(state.phase === "ready" ? "transcribe" : "stop", {
          node: label,
        }),
      }}
      level={() => active.current?.level() ?? 0}
      onRecordStart={start}
      onDiscard={cancel}
      onSend={() => active.current?.stop()}
    />
  );
}

function VoiceButton({ composer, page }: { composer: Composer; page: string }) {
  const mode = useVoice();
  const { state, error, selected } = useCore();
  const screens = useArea("workbench.pages/v1");
  const node = state?.identity.nodeId;
  // Leaving the draft or its host invalidates even a late permission or RPC reply.
  if (
    !node ||
    error ||
    mode === "off" ||
    screens.activeId ||
    !composer.draftKey
  )
    return null;
  return (
    <Capture
      key={JSON.stringify([node, selected, mode, composer.draftKey])}
      composer={composer}
      mode={mode}
      node={node}
      page={page}
    />
  );
}

export default defineView((ui) => {
  const area = "settings.pages/v1";
  const page = ui.pages.register({
    area,
    id: "dictation",
    render: VoiceSettings,
  });
  ui.navigation.add(area, {
    id: "dictation",
    page,
    label: "Voice input",
    order: 8,
    icon: microphone,
  });
  ui.slots.add("composer.voice/v1", (composer: Composer) => (
    <VoiceButton composer={composer} page={page} />
  ));
});
