import microphone from "@iconify-icons/ph/microphone";
import { CircleAlert, X } from "@inf.codes/ui/components/icons";
import * as notifications from "@inf.codes/ui/components/toast";
import { defineView, useArea, useCore } from "@inf.codes/ui-runtime";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useVoiceLabels } from "./i18n";
import { useModels } from "./models";
import {
  languageFor,
  selectedModel,
  usePreference,
  useVoice,
} from "./preferences";
import { type CaptureState, VoiceSession, type VoiceTarget } from "./recording";
import { VoiceSettings } from "./settings";
import { type InlineDictation, VoiceNote } from "./voice-note";

type Composer = {
  draftKey: string;
  locked: boolean;
  voiceBusy: (busy: boolean, inline?: boolean) => void;
  inline?: InlineDictation | null;
  insert: (spoken: string) => void;
};

// A signed view can be newer than the shell displaying it. Keep failures
// out of the draft even on shells without a shared notification manager.
function useVoiceErrors() {
  const t = useVoiceLabels();
  const id = useRef<string | null>(null);
  const [fallback, setFallback] = useState<string>();
  const clear = useCallback(() => {
    if (id.current) notifications.toast.close(id.current);
    id.current = null;
    setFallback(undefined);
  }, []);
  useLayoutEffect(() => {
    if (!fallback) return;
    const timer = window.setTimeout(clear, 5000);
    return () => window.clearTimeout(timer);
  }, [clear, fallback]);
  function report(title: string) {
    if (!notifications?.toast) return setFallback(title);
    id.current = notifications.toast.add({
      type: "error",
      priority: "high",
      title,
      timeout: 5000,
    });
  }
  const message =
    fallback &&
    createPortal(
      <div
        role="alert"
        data-slot="toast"
        className="fixed inset-x-0 top-[calc(3.25rem+env(safe-area-inset-top))] z-[100] mx-auto flex w-[min(22rem,calc(100%-1.5rem))] items-center gap-2.5 rounded-2xl border border-border bg-popover py-2 pr-2 pl-3.5 text-popover-foreground shadow-floating"
      >
        <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 text-[13px] leading-5 [overflow-wrap:anywhere]">
          {fallback}
        </span>
        <button
          type="button"
          className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted"
          aria-label={t("dismiss")}
          onClick={clear}
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>,
      document.body,
    );
  return { clear, report, message };
}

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
  const { local, selected } = useCore();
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
        ? {
            mode: "local",
            model: model.id,
            language: languageFor(model, preference),
            preview: model.preview,
          }
        : null;
  const label = selected ?? t("thisComputer");
  const active = useRef<VoiceSession | null>(null);
  const { clear, report, message } = useVoiceErrors();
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
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector('[role="dialog"], [role="menu"]')
      )
        cancel();
    };
    const picker = latest.current.inline?.picker?.current;
    let choosing = false;
    let resume: (() => void) | undefined;
    const onPick = () => {
      choosing = true;
    };
    const onReturn = () => {
      choosing = false;
    };
    const visibility = () => {
      if (!document.hidden) {
        resume?.();
        resume = undefined;
        onReturn();
      } else if (choosing) {
        resume ??= active.current?.suspendForPicker();
      } else cancel();
    };
    picker?.addEventListener("click", onPick);
    picker?.addEventListener("change", onReturn);
    picker?.addEventListener("cancel", onReturn);
    window.addEventListener("keydown", handleKey);
    window.addEventListener("pagehide", cancel);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      picker?.removeEventListener("click", onPick);
      picker?.removeEventListener("change", onReturn);
      picker?.removeEventListener("cancel", onReturn);
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("pagehide", cancel);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [busy, cancel, locked]);

  function start() {
    if (active.current || locked || document.hidden) return;
    clear();
    if (!target) {
      if (settings.canOpen(page) && screens.canOpen("inf.settings/settings")) {
        settings.open(page);
        screens.open("inf.settings/settings");
      } else report(t("errors.model_missing"));
      return;
    }
    const session = new VoiceSession(
      // A late permission, frame or cleanup belongs to the computer that
      // opened the recording, even if the user has since selected another.
      (method, params) =>
        selected === null
          ? local(method, params)
          : local("network.call", { peer: selected, method, params }),
      (next) => {
        if (active.current !== session) return;
        if (next.phase === "error") {
          report(t(`errors.${next.error}`));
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
    voiceBusy(true, !!composer.inline);
    void session.start();
  }

  return (
    <>
      {message}
      <VoiceNote
        inline={composer.inline}
        state={state}
        statusLabel={
          state.phase === "idle" || state.phase === "recording"
            ? undefined
            : t(state.phase === "ready" ? "limit" : state.phase)
        }
        disabled={locked || (mode === "local" && models === undefined)}
        canRecord={!!target}
        labels={{
          record: t(target ? "start" : "setup", { node: label }),
          recording: t("recording"),
          listening: t("listening"),
          muted: t("muted"),
          preview: t("preview"),
          previewUnavailable: t("previewUnavailable"),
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
    </>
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
