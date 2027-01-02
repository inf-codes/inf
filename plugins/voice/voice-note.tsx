import { Button } from "@inf.codes/ui/components/button";
import {
  AudioLines,
  LoaderCircle,
  Mic,
  Stop,
  X,
} from "@inf.codes/ui/components/icons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import {
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { CaptureState } from "./recording";

const BARS = 24;
const SAMPLE_MS = 80;
const positions = Array.from({ length: BARS }, (_, index) => index);

function clock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function Waveform({
  startedAt,
  level,
  label,
}: {
  startedAt: number;
  level: () => number;
  label: string;
}) {
  const [elapsed, setElapsed] = useState(0);
  const [samples, setSamples] = useState(() => positions.map(() => 0));
  const latest = useRef(level);
  useLayoutEffect(() => {
    latest.current = level;
  });

  useLayoutEffect(() => {
    let smoothed = 0;
    const timer = window.setInterval(() => {
      const raw = latest.current();
      const sample = Number.isFinite(raw)
        ? Math.max(0, Math.min(1, raw * 2))
        : 0;
      smoothed += (sample - smoothed) * (sample > smoothed ? 0.85 : 0.45);
      const value = smoothed;
      setSamples((current) => [...current.slice(1), value]);
      setElapsed(performance.now() - startedAt);
    }, SAMPLE_MS);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  return (
    <>
      <span
        role="timer"
        aria-label={label}
        className="flex shrink-0 items-center gap-2 text-xs font-medium tabular-nums text-foreground"
      >
        <span aria-hidden className="size-1.5 rounded-full bg-danger" />
        {clock(elapsed)}
      </span>
      <span
        aria-hidden
        data-voice-wave=""
        className="flex h-5 min-w-0 items-center justify-end gap-0.5 overflow-hidden text-muted-foreground"
      >
        {positions.map((id) => (
          <span
            key={id}
            className="h-full w-0.5 shrink-0 rounded-full bg-current motion-safe:transition-transform motion-safe:duration-75"
            style={{ transform: `scaleY(${Math.max(0.13, samples[id] ?? 0)})` }}
          />
        ))}
      </span>
    </>
  );
}

// The composer keeps ownership of the draft, file picker and preview tray.
// An older composer can still host the recording controls over its form.
export type InlineDictation = {
  target: HTMLElement;
  picker?: RefObject<HTMLInputElement | null>;
  draft: string;
  content?: ReactNode;
  attachment?: ReactNode;
};

type Props = {
  inline?: InlineDictation | null;
  state: Exclude<CaptureState, { phase: "error" }>;
  disabled: boolean;
  canRecord: boolean;
  statusLabel?: string;
  labels: {
    record: string;
    recording: string;
    listening: string;
    muted: string;
    discard: string;
    send: string;
    preview: string;
    previewUnavailable: string;
  };
  level(): number;
  onRecordStart(): void;
  onDiscard(): void;
  onSend(): void;
};

export function VoiceNote({
  inline,
  state,
  disabled,
  canRecord,
  statusLabel,
  labels,
  level,
  onRecordStart,
  onDiscard,
  onSend,
}: Props) {
  const open = state.phase !== "idle";
  const recording = state.phase === "recording";
  const touch = window.matchMedia("(pointer: coarse)").matches;
  const [form, setForm] = useState<HTMLFormElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const mic = useRef<HTMLButtonElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const press = useRef<AbortController | null>(null);
  const openingTouch = useRef(false);
  const notice =
    recording &&
    (state.muted
      ? labels.muted
      : state.partial === null
        ? labels.previewUnavailable
        : undefined);
  const draft = inline?.draft ?? "";
  const target = inline?.target ?? form;
  const partial = state.partial;
  useLayoutEffect(() => {
    const element = preview.current;
    if (element && (draft || partial)) element.scrollTop = element.scrollHeight;
  }, [draft, partial]);
  useLayoutEffect(() => () => press.current?.abort(), []);
  useLayoutEffect(() => {
    if (open && !inline) setForm(mic.current?.form ?? null);
  }, [open, inline]);
  useLayoutEffect(() => {
    if (open && target) panel.current?.focus({ preventScroll: true });
  }, [open, target]);
  return (
    <div
      data-state={state.phase}
      data-voice-active={open ? "" : undefined}
      className="relative flex size-9 shrink-0 items-center justify-center sm:size-8"
    >
      <Tooltip disabled={touch}>
        <TooltipTrigger
          render={
            <Button
              ref={mic}
              type="button"
              variant="ghost"
              size="icon"
              aria-label={labels.record}
              disabled={disabled || open}
              onPointerDown={(event) => {
                if (
                  !canRecord ||
                  !event.isPrimary ||
                  event.button !== 0 ||
                  event.ctrlKey
                )
                  return;
                // Begin at contact. Don't wait for a long press, touch-up, or
                // the synthetic click. Keyboard and assistive clicks still work.
                const pointer = event.pointerId;
                openingTouch.current = event.pointerType !== "mouse";
                const bounds = event.currentTarget.getBoundingClientRect();
                press.current?.abort();
                const controller = new AbortController();
                press.current = controller;
                const end = (up: PointerEvent) => {
                  if (up.pointerId !== pointer) return;
                  controller.abort();
                  if (
                    up.type === "pointercancel" ||
                    up.clientX < bounds.left ||
                    up.clientX > bounds.right ||
                    up.clientY < bounds.top ||
                    up.clientY > bounds.bottom
                  )
                    onDiscard();
                };
                const options = { capture: true, signal: controller.signal };
                window.addEventListener("pointercancel", end, options);
                window.addEventListener("pointerup", end, options);
                onRecordStart();
              }}
              onClick={(event) => {
                if (!canRecord || !window.PointerEvent || event.detail === 0) {
                  openingTouch.current = false;
                  onRecordStart();
                }
              }}
              className="size-full rounded-full text-muted-foreground hover:text-foreground motion-safe:active:scale-95"
            />
          }
        >
          <Mic className="size-4" />
        </TooltipTrigger>
        <TooltipContent>{labels.record}</TooltipContent>
      </Tooltip>
      {open &&
        target &&
        createPortal(
          <div
            ref={panel}
            tabIndex={-1}
            data-inf-view="inf.voice"
            data-voice-panel=""
            // Mobile browsers retarget the opening tap's synthetic click to
            // the new button under the finger. A fresh press or a keyboard
            // click must still work immediately, even for a very fast stop.
            onPointerDownCapture={() => {
              openingTouch.current = false;
            }}
            onMouseDownCapture={(event) => {
              if (openingTouch.current) event.preventDefault();
            }}
            onClickCapture={(event) => {
              if (!openingTouch.current) return;
              openingTouch.current = false;
              if (event.detail === 0) return;
              event.preventDefault();
              event.stopPropagation();
            }}
            className={
              inline
                ? "min-w-0 outline-none"
                : "absolute inset-0 z-10 flex min-w-0 flex-col justify-center rounded-[inherit] bg-card p-2 outline-none"
            }
          >
            <div
              ref={preview}
              dir="auto"
              className="min-w-0 overflow-y-auto overscroll-contain px-2 py-1.5 text-(length:--text-message) leading-6 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere] [scrollbar-width:none] pointer-coarse:text-base"
              style={
                inline
                  ? {
                      minHeight:
                        "min(28dvh,var(--prompt-max-height,100dvh),2.25rem)",
                      maxHeight:
                        "min(28dvh,var(--prompt-max-height,100dvh),9.75rem)",
                    }
                  : undefined
              }
            >
              {inline?.content ?? draft}
              {draft && !/\s$/.test(draft) && (partial || notice) ? " " : null}
              {partial && (
                <span
                  role="status"
                  aria-label={labels.preview}
                  aria-atomic="true"
                  data-voice-preview=""
                >
                  {partial}
                </span>
              )}
              {recording && !notice && !partial && !draft && (
                <span className="text-muted-foreground">
                  {labels.listening}
                </span>
              )}
              {notice && (
                <span className="text-muted-foreground" role="status">
                  {notice}
                </span>
              )}
              {recording && !notice && (!!partial || !!draft) && (
                <span
                  aria-hidden
                  className="ml-0.5 inline-block h-4 w-0.5 rounded-full bg-brand align-[-2px]"
                />
              )}
            </div>
            <div
              data-prompt-toolbar=""
              className="mt-3.5 flex min-h-8 min-w-0 shrink-0 items-center gap-1 text-muted-foreground @max-[27rem]/editor:mt-1.5"
            >
              {inline?.attachment}
              <span aria-live="polite" className="sr-only">
                {recording ? labels.recording : statusLabel}
              </span>
              <div className="mr-auto flex min-w-0 items-center gap-2.5 px-2">
                {recording ? (
                  <Waveform
                    label={labels.recording}
                    startedAt={state.startedAt}
                    level={level}
                  />
                ) : (
                  <span
                    className="flex min-w-0 items-center gap-2 text-(length:--text-ui)"
                    aria-hidden="true"
                  >
                    {state.phase !== "ready" && (
                      <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" />
                    )}
                    <span className="truncate">{statusLabel}</span>
                  </span>
                )}
              </div>
              <Tooltip disabled={touch}>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={labels.discard}
                      onClick={onDiscard}
                      className="size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground motion-safe:active:scale-95"
                    />
                  }
                >
                  <X className="size-4" />
                </TooltipTrigger>
                <TooltipContent>{labels.discard}</TooltipContent>
              </Tooltip>
              {(recording || state.phase === "ready") && (
                <Tooltip disabled={touch}>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon"
                        aria-label={labels.send}
                        onClick={onSend}
                        className="size-8 shrink-0 rounded-full motion-safe:active:scale-95"
                      />
                    }
                  >
                    {recording ? (
                      <Stop className="size-4 [--icon-fill:1]" />
                    ) : (
                      <AudioLines className="size-4" />
                    )}
                  </TooltipTrigger>
                  <TooltipContent>{labels.send}</TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>,
          target,
        )}
    </div>
  );
}
