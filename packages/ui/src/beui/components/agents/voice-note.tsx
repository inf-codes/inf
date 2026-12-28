"use client";

// beui.dev/components/agents/voice-note

import {
  AnimatePresence,
  type AnimationPlaybackControls,
  animate,
  isMotionValue,
  type MotionValue,
  motion,
  useMotionTemplate,
  useMotionValue,
  useReducedMotion,
} from "motion/react";
import {
  type ComponentProps,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowUp,
  AudioLines,
  Check,
  LoaderCircle,
  Mic,
  Stop,
  Trash2,
} from "../../../components/icons";
import { StatusDot } from "../../../components/status-dot";
import { cn } from "../../../lib/utils";
import { EASE_OUT, SPRING_PRESS } from "../../lib/ease";
import { useMessages } from "../../lib/i18n";
import { Tooltip } from "../motion/tooltip";
import { IconSwap } from "./icon-swap";

/** English defaults. Override per instance with `labels`, or app-wide with `LocaleProvider`. */
export const voiceNoteMessages = {
  record: "Record voice note",
  send: "Send voice note",
  discard: "Discard recording",
  recording: "Recording",
  sent: "Voice note sent",
};

export type VoiceNoteMessages = typeof voiceNoteMessages;

export interface VoiceNoteProps
  extends Omit<ComponentProps<"div">, "children" | "onSubmit"> {
  /** Supply a real input level. A getter is sampled only while recording. */
  level?: number | MotionValue<number> | (() => number);
  /** Set by the recording owner, including permission and processing stages. */
  phase?:
    | "idle"
    | "requesting"
    | "recording"
    | "ready"
    | "stopping"
    | "transcribing";
  /** Monotonic start time, measured after microphone access is granted. */
  startedAt?: number;
  /** Description of the current non-recording stage. */
  statusLabel?: string;
  /** Replace the contents of the enclosing prompt without unmounting its draft. */
  inComposer?: boolean;
  /** Called when recording starts. Start your recorder here; the component never opens the microphone. */
  onRecordStart?: () => void;
  /** Called when the recording is thrown away, from the discard button or Escape. */
  onDiscard?: () => void;
  /** Called with the recording's length in ms when it is sent. */
  onSend?: (durationMs: number) => void;
  /** Blocks starting a recording. Default: false */
  disabled?: boolean;
  /** Override any built-in string, e.g. for translation. */
  labels?: Partial<VoiceNoteMessages>;
}

// Half the control's height: the mic's radius, and the bar's end caps.
const RADIUS = 20;
// Enough to fill a wide bar; the oldest fade out at the left.
const BARS = 56;
const SAMPLE_MS = 90;
// One bar's width plus the gap after it, in px: how far the strip moves per sample.
const BAR_STEP = 5;
// How far each sample moves toward the new level (0–1); lower is smoother.
const SMOOTHING = 0.6;
// The newest bar grows to its height as it arrives.
const BAR_IN = { duration: 0.14, ease: EASE_OUT } as const;

type Sample = { id: number; value: number };

function emptyWave(): Sample[] {
  return Array.from({ length: BARS }, (_, id) => ({ id, value: 0 }));
}
const SENT_MS = 1200;
// The bar's controls fade in as it opens and out as soon as it starts to close.
const CONTENT_IN = { duration: 0.2, ease: EASE_OUT, delay: 0.08 } as const;
const CONTENT_OUT = { duration: 0.1, ease: EASE_OUT } as const;
// The mic's icon fades in at the bar's centre as it folds, so the bar lands as
// the mic itself.
const ICON_IN = { duration: 0.16, ease: EASE_OUT, delay: 0.06 } as const;
// A visible bounce both ways, local because only this morph wants it.
// Opening overshoots about 6% (~11px a side on a 384px bar, inside OVERSHOOT).
const OPEN_BOUNCE = { type: "spring", duration: 0.55, bounce: 0.34 } as const;
// Closing squeezes past the mic's circle and pops back. Gentler than opening:
// the same bounce would pinch the 40px circle to a sliver.
const CLOSE_BOUNCE = { type: "spring", duration: 0.5, bounce: 0.25 } as const;
// Room (px) on each side for the open bounce to overshoot into: the bar rests
// this far inside a frame that is wider than the control.
const OVERSHOOT = 16;

function clock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The owner handles microphone access, recording limits and transcription.
 * Reaching a limit never sends audio. The ready state requires confirmation.
 */
export function VoiceNote({
  level,
  onRecordStart,
  onDiscard,
  onSend,
  phase,
  startedAt,
  statusLabel,
  inComposer = false,
  disabled = false,
  labels,
  className,
  ...props
}: VoiceNoteProps) {
  const t = useMessages("voiceNote", voiceNoteMessages, labels);
  const reduce = useReducedMotion() ?? false;
  const [internal, setInternal] = useState(false);
  const mode = phase ?? (internal ? "recording" : "idle");
  const open = mode !== "idle";
  const recording = mode === "recording";
  const canSend = recording || mode === "ready";
  // The bar stays mounted while it folds away, after recording has stopped.
  const [barShown, setBarShown] = useState(false);
  const [sent, setSent] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  // Each sample keeps its id for life, so its bar keeps its height and moves
  // with the strip instead of taking on its neighbour's height every tick.
  const [samples, setSamples] = useState<Sample[]>(emptyWave);
  const sampleId = useRef(BARS);
  const smoothed = useRef(0);
  // The strip slides left by one bar per sample, linearly, so the waveform
  // scrolls continuously rather than stepping.
  const scroll = useMotionValue(0);
  const clockStart = useRef(0);
  const barRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<HTMLFormElement | null>(null);
  const micRef = useRef<HTMLButtonElement>(null);
  const discardRef = useRef<HTMLButtonElement>(null);
  const morph = useRef<AnimationPlaybackControls | undefined>(undefined);
  const latest = useRef(level);
  useLayoutEffect(() => {
    latest.current = level;
  });

  // A single clip spring moves the border with the ends of the bar. The
  // full-width composer variant uses a separate layer over the intact draft.
  const inset = useMotionValue(10_000);
  const right = inset;
  const frameClip = useMotionTemplate`inset(0 ${right}px 0 ${inset}px round ${RADIUS}px)`;
  const surfaceClip = useMotionTemplate`inset(0 ${right}px 0 ${inset}px round ${RADIUS - 1}px)`;
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (inComposer) {
      setForm(micRef.current?.form ?? null);
      setBarShown(open);
      if (!open && barRef.current?.contains(document.activeElement))
        restoreFocus.current = true;
      return;
    }
    const width = barRef.current?.offsetWidth ?? 0;
    const closed = Math.max(0, (width - 2 * RADIUS) / 2 + OVERSHOOT);
    morph.current?.stop();
    if (open) {
      setBarShown(true);
      inset.set(reduce ? OVERSHOOT : closed);
      if (!reduce) morph.current = animate(inset, OVERSHOOT, OPEN_BOUNCE);
    } else if (reduce || !morph.current) {
      inset.set(closed);
      setBarShown(false);
    } else {
      restoreFocus.current = Boolean(
        barRef.current?.contains(document.activeElement),
      );
      morph.current = animate(inset, closed, {
        ...CLOSE_BOUNCE,
        onComplete: () => setBarShown(false),
      });
    }
  }, [inComposer, inset, open, reduce]);

  function start() {
    if (disabled || open || barShown) return;
    setSent(false);
    if (!phase) setInternal(true);
    onRecordStart?.();
  }

  function stop(send: boolean) {
    if (!open || (send && !canSend)) return;
    if (!phase) {
      setInternal(false);
      setSent(send);
    }
    if (send)
      onSend?.(recording ? performance.now() - clockStart.current : elapsed);
    else onDiscard?.();
  }

  // Permission dialogs can remain open for a long time. Start the waveform
  // and clock only after the recorder itself is running.
  useEffect(() => {
    if (!recording) return;
    clockStart.current = startedAt ?? performance.now();
    setElapsed(0);
    setSamples(emptyWave());
    smoothed.current = 0;
    const timer = window.setInterval(() => {
      const input = latest.current;
      const raw =
        typeof input === "function"
          ? input()
          : isMotionValue(input)
            ? input.get()
            : (input ?? 0);
      const sample = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
      smoothed.current += (sample - smoothed.current) * SMOOTHING;
      const id = sampleId.current++;
      const value = smoothed.current;
      setSamples((current) => [...current.slice(1), { id, value }]);
      if (!reduce) {
        scroll.set(BAR_STEP);
        animate(scroll, 0, { duration: SAMPLE_MS / 1000, ease: "linear" });
      }
      setElapsed(performance.now() - clockStart.current);
    }, SAMPLE_MS);
    return () => {
      window.clearInterval(timer);
      scroll.stop();
    };
  }, [recording, startedAt, reduce, scroll]);

  // Focus the visible controls only when the previous trigger has lost focus.
  useEffect(() => {
    if (
      open &&
      barShown &&
      (document.activeElement === document.body ||
        document.activeElement === micRef.current)
    ) {
      discardRef.current?.focus({ preventScroll: true });
    }
    if (!barShown && restoreFocus.current) {
      if (document.activeElement === document.body)
        micRef.current?.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
  }, [open, barShown]);

  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(() => setSent(false), SENT_MS);
    return () => window.clearTimeout(timer);
  }, [sent]);

  useEffect(() => () => morph.current?.stop(), []);

  const controls = (
    <>
      {" "}
      <Tooltip content={t("discard")} side="top">
        <motion.button
          ref={discardRef}
          type="button"
          aria-label={t("discard")}
          onClick={() => stop(false)}
          whileTap={reduce ? undefined : { scale: 0.95 }}
          transition={SPRING_PRESS}
          className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Trash2 className="size-4" />
        </motion.button>
      </Tooltip>
      {recording ? (
        <>
          <span
            role="timer"
            aria-label={t("recording")}
            className="flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums text-foreground"
          >
            <motion.span
              className="inline-flex"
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

          {/* Newest sample on the right. The strip scrolls left as a whole
                  and each bar keeps its height; only the newest bar grows in.
                  Bars scale, they never resize, and the oldest fade out at
                  the left edge instead of being cut off. */}
          <span
            aria-hidden="true"
            className={cn(
              "flex h-6 min-w-0 flex-1 items-center justify-end overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_28px)]",
              inComposer && "h-9",
            )}
          >
            <motion.span
              style={{ x: scroll }}
              className={cn(
                "flex h-full shrink-0 items-center gap-[2px]",
                inComposer && "w-full min-w-[280px] justify-between",
              )}
            >
              {samples.map((sample) => (
                <motion.span
                  key={sample.id}
                  initial={
                    sample.id >= BARS && !reduce ? { scaleY: 0.12 } : false
                  }
                  animate={{ scaleY: Math.max(0.12, sample.value) }}
                  transition={reduce ? { duration: 0 } : BAR_IN}
                  className="h-full w-[3px] shrink-0 origin-center rounded-full bg-foreground/70"
                />
              ))}
            </motion.span>
          </span>
        </>
      ) : (
        <span
          className="flex min-w-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground"
          aria-hidden="true"
        >
          {mode === "ready" ? null : (
            <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" />
          )}
          <span className="truncate">{statusLabel}</span>
        </span>
      )}
      {canSend ? (
        <Tooltip content={t("send")} side="top">
          <motion.button
            type="button"
            aria-label={t("send")}
            onClick={() => stop(true)}
            whileTap={reduce ? undefined : { scale: 0.95 }}
            transition={SPRING_PRESS}
            className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            {mode === "ready" ? (
              <AudioLines className="size-4" />
            ) : phase ? (
              <Stop className="size-3.5 [--icon-fill:0.72]" />
            ) : (
              <ArrowUp className="size-4" />
            )}
          </motion.button>
        </Tooltip>
      ) : null}
    </>
  );
  return (
    <div
      data-state={sent ? "sent" : mode}
      data-voice-active={inComposer && open ? "" : undefined}
      className={cn(
        "relative flex h-10 w-full items-center justify-center",
        inComposer && "size-9 shrink-0 sm:size-8",
        className,
      )}
      {...props}
    >
      <span aria-live="polite" className="sr-only">
        {recording ? t("recording") : sent ? t("sent") : statusLabel}
      </span>

      <Tooltip content={barShown ? null : t("record")} side="top">
        <motion.button
          ref={micRef}
          type="button"
          aria-label={t("record")}
          disabled={disabled}
          inert={barShown}
          onClick={start}
          // The bar takes its place while open and lands back as an exact copy
          // of it, so the swap either way is instant and invisible.
          initial={false}
          animate={{ opacity: barShown ? 0 : 1 }}
          transition={{ duration: 0 }}
          whileTap={reduce ? undefined : { scale: 0.95 }}
          className={cn(
            "grid size-10 shrink-0 place-items-center rounded-full border border-border bg-background text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
            inComposer &&
              "size-full border-transparent bg-transparent hover:bg-accent",
            sent && "text-foreground hover:text-foreground",
          )}
        >
          <IconSwap id={sent ? "sent" : "mic"}>
            {sent ? <Check className="size-4" /> : <Mic className="size-4" />}
          </IconSwap>
        </motion.button>
      </Tooltip>

      {inComposer ? (
        form &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                data-voice-panel=""
                ref={barRef}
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
                  delay: reduce ? 0 : 0.035,
                }}
                className="absolute inset-0 z-10 flex min-w-0 origin-bottom items-center gap-2 rounded-[inherit] px-2 sm:gap-3 sm:px-2"
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    stop(false);
                  }
                }}
              >
                <span aria-live="polite" className="sr-only">
                  {recording ? t("recording") : statusLabel}
                </span>
                {controls}
              </motion.div>
            )}
          </AnimatePresence>,
          form,
        )
      ) : (
        <div ref={barRef} className="pointer-events-none absolute inset-0">
          {barShown ? (
            <motion.div
              inert={!open}
              // With reduced motion the bar does not morph, so it fades instead.
              initial={reduce ? { opacity: 0 } : { y: 0 }}
              animate={{
                opacity: reduce && !open ? 0 : 1,
                y: 0,
              }}
              transition={{
                opacity: { duration: reduce ? 0.15 : 0 },
                y: reduce ? { duration: 0 } : open ? OPEN_BOUNCE : CLOSE_BOUNCE,
              }}
              style={{ clipPath: frameClip, borderRadius: RADIUS }}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                stop(false);
              }}
              // Wider than the control by OVERSHOOT each side, so the open bounce
              // has room to swing past full width.
              className="pointer-events-auto absolute inset-y-0 -inset-x-4 bg-border p-px"
            >
              <motion.div
                style={{ clipPath: surfaceClip, borderRadius: RADIUS - 1 }}
                className="relative size-full bg-background"
              >
                {/* Folding, the bar becomes the mic: its icon fades in at the centre. */}
                <motion.span
                  aria-hidden="true"
                  initial={{ opacity: 0 }}
                  animate={{
                    opacity: open ? 0 : 1,
                    transition: open ? CONTENT_OUT : ICON_IN,
                  }}
                  className={cn(
                    "pointer-events-none absolute inset-0 grid place-items-center",
                    sent ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {sent ? (
                    <Check className="size-4" />
                  ) : (
                    <Mic className="size-4" />
                  )}
                </motion.span>
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{
                    opacity: open ? 1 : 0,
                    transition: open ? CONTENT_IN : CONTENT_OUT,
                  }}
                  // The visible bar starts OVERSHOOT in from the surface's edge.
                  className="flex size-full items-center gap-2 px-[19px]"
                >
                  {controls}
                </motion.div>
              </motion.div>
            </motion.div>
          ) : null}
        </div>
      )}
    </div>
  );
}
