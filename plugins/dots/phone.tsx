import end from "@iconify-icons/ph/phone-disconnect-fill";
import phone from "@iconify-icons/ph/phone-fill";
import { Mic, MicOff } from "@inf.codes/ui/components/icons";
import { Icon, type Translate, useI18n } from "@inf.codes/ui-runtime";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type CallControl,
  type CallIssue,
  dial,
  type Exchange,
  type Phase,
} from "./call";
import type { VoiceNotice } from "./control/commands";
import type { VoiceControl, VoiceMode } from "./control/voice";
import type { Link } from "./mcp/link";

function describe(tr: Translate, issue: CallIssue) {
  switch (issue) {
    case "unsupported":
      return tr("Calls need a device with WebRTC and microphone support.");
    case "microphone":
      return tr("Allow microphone access for Inf and try calling again.");
    case "speaker":
      return tr("Could not play audio from this call.");
    case "lost":
      return tr("The call disconnected. Check your connection.");
    case "busy":
      return tr("A call is already active. End it before calling again.");
    case "limit":
      return tr("ChatGPT’s voice limit was reached. Try later.");
    case "denied":
      return tr("ChatGPT did not allow a voice call for this Dot or account.");
    default:
      return tr("Could not connect the call. Try again.");
  }
}

function time(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

export function usePhone(
  exchange: Exchange,
  after: () => void,
  expand: (show: boolean) => void,
  tools?: Omit<VoiceControl, "mode" | "notice">,
  native?: Link,
  online = false,
) {
  const { t: tr } = useI18n("ui");
  const [mode, setMode] = useState<VoiceMode>("waiting");
  const [notice, show] = useState<VoiceNotice>();
  useEffect(() => {
    if (!notice || notice.state === "working") return;
    const timer = window.setTimeout(() => show(undefined), 12000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [phase, setPhase] = useState<Phase>();
  const [muted, mute] = useState(false);
  const [since, start] = useState<number>();
  const [seconds, elapsed] = useState(0);
  const [problem, fail] = useState<CallIssue>();
  const active = useRef<CallControl | undefined>(undefined);
  // Only ChatGPT can choose a tool or speak its result in a Dot call.
  // Never forward the transcript when that tool path is selected.
  useLayoutEffect(() => {
    if (native) {
      active.current?.disableBridge();
      setMode("waiting");
    }
    show(undefined);
  }, [native]);
  useLayoutEffect(() => {
    if (phase !== "live" || !native || !online) {
      show((last) => (last?.state === "working" ? undefined : last));
      return;
    }
    const display = (event: Event) =>
      show((event as CustomEvent<VoiceNotice>).detail);
    native.addEventListener("tool", display);
    return () => native.removeEventListener("tool", display);
  }, [phase, native, online]);
  useEffect(() => {
    if (since === undefined) return;
    const timer = window.setInterval(
      () => elapsed(Math.floor((Date.now() - since) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [since]);
  useEffect(
    () => () => {
      active.current?.end();
    },
    [],
  );

  function call() {
    if (active.current) return;
    expand(false);
    fail(undefined);
    mute(false);
    show(undefined);
    setMode("waiting");
    elapsed(0);
    setPhase("microphone");
    let done = false;
    const control = dial(
      exchange,
      (next) => {
        if (next === "live") start((current) => current ?? Date.now());
        setPhase(next);
      },
      (issue) => {
        done = true;
        active.current = undefined;
        setPhase(undefined);
        start(undefined);
        fail(issue);
        if (issue) expand(true);
        else after();
      },
      tools ? { ...tools, mode: setMode, notice: show } : undefined,
    );
    if (!done) active.current = control;
  }
  const line =
    phase === "microphone"
      ? tr("Waiting for microphone…")
      : phase === "connecting"
        ? tr("Calling…")
        : phase === "reconnecting"
          ? tr("Reconnecting…")
          : phase === "live"
            ? muted
              ? tr("Muted · {time}", { time: time(seconds) })
              : time(seconds)
            : "";
  const status =
    phase === "live" && native
      ? line + (online ? " · MCP" : ` · ${tr("MCP offline")}`)
      : phase === "live" && tools && mode !== "waiting"
        ? line +
          (mode === "local" || mode === "captions"
            ? ` · ${tr("Inf via chat")}`
            : ` · ${tr("Voice only")}`)
        : line;
  const micLabel = muted ? tr("Unmute microphone") : tr("Mute microphone");
  return {
    active: !!phase,
    dialing: phase === "connecting" || phase === "reconnecting",
    status,
    notice: phase && (tools || native) ? notice : undefined,
    problem: problem ? describe(tr, problem) : "",
    clear: () => fail(undefined),
    controls: phase ? (
      <>
        <button
          type="button"
          className="dots-tool dots-mic"
          onClick={() => {
            active.current?.mute(!muted);
            mute(!muted);
          }}
          aria-pressed={muted}
          aria-label={micLabel}
          title={micLabel}
        >
          {muted ? <MicOff size={19} /> : <Mic size={19} />}
        </button>
        <button
          type="button"
          className="dots-tool dots-end"
          aria-label={tr("End call")}
          title={tr("End call")}
          onClick={() => active.current?.end()}
        >
          <Icon glyph={end} size={20} />
        </button>
      </>
    ) : (
      <button
        type="button"
        className="dots-tool dots-call"
        title={tr("Call Dot")}
        aria-label={tr("Call Dot")}
        onClick={(event) => {
          if (event.nativeEvent.isTrusted && !document.hidden) call();
        }}
      >
        <Icon glyph={phone} size={18} />
      </button>
    ),
  };
}
