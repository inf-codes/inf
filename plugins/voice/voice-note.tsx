// Adapted from the original beui.dev VoiceNote in the chat composer.
// The host keeps the underlying draft mounted while this panel is active.
import { Button } from "@inf.codes/ui/components/button";
import {
  AudioLines,
  LoaderCircle,
  Mic,
  Stop,
  Trash2,
} from "@inf.codes/ui/components/icons";
import { StatusDot } from "@inf.codes/ui/components/status-dot";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inf.codes/ui/components/tooltip";
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
} from "motion/react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CaptureState } from "./recording";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;
const BARS = 56;
const SAMPLE_MS = 90;
const BAR_STEP = 5;
const SMOOTHING = 0.6;
const BAR_IN = { duration: 0.14, ease: EASE_OUT } as const;

function emptyWave() {
  return Array.from({ length: BARS }, (_, id) => ({ id, value: 0 }));
}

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
  const reduce = useReducedMotion() ?? false;
  const [elapsed, setElapsed] = useState(0);
  const [samples, setSamples] = useState(emptyWave);
  const scroll = useMotionValue(0);
  const latest = useRef(level);
  useLayoutEffect(() => {
    latest.current = level;
  });

  useLayoutEffect(() => {
    let next = BARS;
    let smoothed = 0;
    const timer = window.setInterval(() => {
      const raw = latest.current();
      const sample = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
      smoothed += (sample - smoothed) * SMOOTHING;
      const item = { id: next++, value: smoothed };
      setSamples((current) => [...current.slice(1), item]);
      if (!reduce) {
        scroll.set(BAR_STEP);
        animate(scroll, 0, { duration: SAMPLE_MS / 1000, ease: "linear" });
      }
      setElapsed(performance.now() - startedAt);
    }, SAMPLE_MS);
    return () => {
      window.clearInterval(timer);
      scroll.stop();
    };
  }, [startedAt, reduce, scroll]);

  return (
    <>
      <span
        role="timer"
        aria-label={label}
        className="flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums text-foreground"
      >
        <motion.span
          animate={reduce ? undefined : { opacity: [1, 0.35, 1] }}
          transition={{
            duration: 1.2,
            ease: "easeInOut",
            repeat: Number.POSITIVE_INFINITY,
          }}
        >
          <StatusDot active />
        </motion.span>
        {clock(elapsed)}
      </span>
      <span
        aria-hidden="true"
        className="flex h-9 min-w-0 flex-1 items-center justify-end overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_28px)]"
      >
        <motion.span
          data-inf-view="inf.voice"
          style={{ x: scroll }}
          className="flex h-full w-full min-w-[280px] shrink-0 items-center justify-between gap-[2px]"
        >
          {samples.map((sample) => (
            <motion.span
              data-inf-view="inf.voice"
              key={sample.id}
              initial={sample.id >= BARS && !reduce ? { scaleY: 0.12 } : false}
              animate={{ scaleY: Math.max(0.12, sample.value) }}
              transition={reduce ? { duration: 0 } : BAR_IN}
              className="h-full w-[3px] shrink-0 origin-center rounded-full bg-foreground/70"
            />
          ))}
        </motion.span>
      </span>
    </>
  );
}

type Props = {
  state: Exclude<CaptureState, { phase: "error" }>;
  disabled: boolean;
  canRecord: boolean;
  statusLabel?: string;
  labels: {
    record: string;
    recording: string;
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
  const reduce = useReducedMotion() ?? false;
  const open = state.phase !== "idle";
  const recording = state.phase === "recording";
  const touch = window.matchMedia("(pointer: coarse)").matches;
  const [form, setForm] = useState<HTMLFormElement | null>(null);
  const discardRef = useRef<HTMLButtonElement>(null);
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
  const partial = notice || state.partial;
  useLayoutEffect(() => {
    const element = preview.current;
    if (element && partial) element.scrollTop = element.scrollHeight;
  }, [partial]);
  useLayoutEffect(() => () => press.current?.abort(), []);
  useLayoutEffect(() => {
    if (open) setForm(mic.current?.form ?? null);
  }, [open]);
  useLayoutEffect(() => {
    if (open && form) discardRef.current?.focus({ preventScroll: true });
  }, [open, form]);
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
      {form &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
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
                initial={reduce ? false : { opacity: 0, scale: 0.97, y: 5 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{
                  opacity: 0,
                  scale: 0.985,
                  y: 3,
                  transition: { duration: reduce ? 0 : 0.1, ease: EASE_OUT },
                }}
                transition={{
                  duration: reduce ? 0 : 0.19,
                  ease: EASE_OUT,
                }}
                className="absolute inset-0 z-10 flex min-w-0 origin-bottom items-center gap-2 rounded-[inherit] px-2 sm:gap-3"
              >
                <span aria-live="polite" className="sr-only">
                  {recording ? labels.recording : statusLabel}
                </span>
                <Tooltip disabled={touch}>
                  <TooltipTrigger
                    render={
                      <Button
                        ref={discardRef}
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={labels.discard}
                        onClick={onDiscard}
                        className="size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground motion-safe:active:scale-95"
                      />
                    }
                  >
                    <Trash2 className="size-4" />
                  </TooltipTrigger>
                  <TooltipContent>{labels.discard}</TooltipContent>
                </Tooltip>
                <div className="flex h-full min-w-0 flex-1 flex-col justify-center gap-1 py-1">
                  {partial && (
                    <div
                      ref={preview}
                      role="status"
                      aria-label={labels.preview}
                      aria-atomic="true"
                      data-voice-preview=""
                      dir="auto"
                      className={
                        notice
                          ? "truncate text-center text-xs text-muted-foreground"
                          : "max-h-10 overflow-y-auto overscroll-contain text-sm leading-5 text-foreground [overflow-wrap:anywhere] [scrollbar-width:none]"
                      }
                    >
                      {partial}
                    </div>
                  )}
                  {recording ? (
                    <span className="flex min-w-0 shrink-0 items-center gap-2">
                      <Waveform
                        label={labels.recording}
                        startedAt={state.startedAt}
                        level={level}
                      />
                    </span>
                  ) : (
                    <span
                      className="flex h-9 min-w-0 shrink-0 items-center justify-center gap-2 text-xs text-muted-foreground"
                      aria-hidden="true"
                    >
                      {state.phase !== "ready" && (
                        <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" />
                      )}
                      <span className="truncate">{statusLabel}</span>
                    </span>
                  )}
                </div>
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
                        <Stop className="size-3.5 [--icon-fill:0.72]" />
                      ) : (
                        <AudioLines className="size-4" />
                      )}
                    </TooltipTrigger>
                    <TooltipContent>{labels.send}</TooltipContent>
                  </Tooltip>
                )}
              </motion.div>
            )}
          </AnimatePresence>,
          form,
        )}
    </div>
  );
}
