import { type AudioEnvironment, VoiceLevel } from "./level";
import type { Language } from "./preferences";
import { encode, Preview } from "./preview";
import { codeOf, isObject, type Query } from "./rpc";

export type VoiceTarget =
  | { mode: "codex" }
  | {
      mode: "local";
      model: string;
      language: Language;
      preview?: "stream" | "window";
    };

function selection(
  target: Extract<VoiceTarget, { mode: "local" }>,
): Record<string, string> {
  return target.language === "auto"
    ? { model: target.model }
    : { model: target.model, language: target.language };
}

const MAX_BYTES = 680_000;
const MAX_MS = 120_000;
const formats = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
  "audio/ogg",
];
const remoteErrors = [
  "auth_required",
  "unavailable",
  "timeout",
  "invalid_audio",
  "failed",
  "rate_limited",
  "model_missing",
  "model_invalid",
  "model_load",
  "language_mismatch",
  "busy",
] as const;
type RemoteError = (typeof remoteErrors)[number];

export type Failure =
  | RemoteError
  | "permission"
  | "unsupported"
  | "no_device"
  | "in_use"
  | "interrupted"
  | "size"
  | "offline"
  | "unknown";

export type CaptureState = (
  | {
      phase: "idle" | "requesting" | "stopping" | "ready" | "transcribing";
    }
  | { phase: "recording"; startedAt: number; muted: boolean }
  | { phase: "error"; error: Failure }
) & { partial?: string | null };

export function transcript(
  reply: unknown,
): { text: string } | { error: RemoteError } {
  if (isObject(reply)) {
    if ("error" in reply)
      return {
        error: remoteErrors.find((error) => reply.error === error) ?? "failed",
      };
    if (typeof reply.text === "string")
      return reply.text.trim()
        ? { text: reply.text.trim() }
        : { error: "invalid_audio" };
  }
  return { error: "failed" };
}

function captureError(error: unknown): Failure {
  if (!error || typeof error !== "object" || !("name" in error))
    return "failed";
  switch (error.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "permission";
    case "NotFoundError":
    case "OverconstrainedError":
      return "no_device";
    case "NotReadableError":
      return "in_use";
    case "NotSupportedError":
      return "unsupported";
    case "AbortError":
      return "interrupted";
    default:
      return "failed";
  }
}

function release(stream: MediaStream) {
  for (const track of stream.getTracks()) {
    track.onended = null;
    track.onmute = null;
    track.onunmute = null;
    track.stop();
  }
}

interface Environment extends AudioEnvironment {
  navigator?: { mediaDevices?: Pick<MediaDevices, "getUserMedia"> };
  MediaRecorder?: typeof MediaRecorder;
}

// One instance per explicit gesture. Cancellation also invalidates a late
// microphone permission, final chunk, encoding task or transcription reply.
export class VoiceSession {
  private readonly meter = new VoiceLevel();
  private stream?: MediaStream;
  private recorder?: MediaRecorder;
  private state: CaptureState = { phase: "idle" };
  private timer?: ReturnType<typeof setTimeout>;
  private preview?: Preview;
  private partial?: string | null;
  private chunks: Blob[] = [];
  private bytes = 0;
  private mime = "";
  private ended = false;
  private submit = false;

  constructor(
    private readonly query: Query,
    private readonly changed: (next: CaptureState) => void,
    private readonly insert: (text: string) => void,
    private readonly target: VoiceTarget,
    private readonly browser: Environment = globalThis,
  ) {}

  private update(state: CaptureState) {
    this.state = state;
    this.changed(
      this.partial !== undefined && !this.ended
        ? { ...state, partial: this.partial }
        : state,
    );
  }

  private showPreview(text?: string) {
    if (this.ended || this.state.phase !== "recording") return;
    const partial = text ?? null;
    if (partial === this.partial) return;
    this.partial = partial;
    this.update(this.state);
  }

  async start() {
    if (this.ended || this.state.phase !== "idle") return;
    this.update({ phase: "requesting" });
    try {
      const devices = this.browser.navigator?.mediaDevices;
      const Recorder = this.browser.MediaRecorder;
      const supported = formats.filter((format) =>
        Recorder?.isTypeSupported?.(format),
      );
      if (!devices?.getUserMedia || !Recorder || !supported.length) {
        this.end("unsupported");
        return;
      }

      const audio = {
        channelCount: { ideal: 1 },
        latency: { ideal: 0 },
        // Prefer the original input over speech processing that can gate
        // the start of quiet words. Unsupported preferences are optional.
        echoCancellation: { ideal: false },
        noiseSuppression: { ideal: false },
        autoGainControl: { ideal: false },
      };
      const request = devices.getUserMedia({ audio, video: false });
      const { target } = this;
      this.meter.open(
        this.browser,
        target.mode === "local" && !!target.preview,
      );
      const stream = await request;
      if (this.ended) {
        release(stream);
        return;
      }
      this.stream = stream;
      const track = stream
        .getTracks()
        .find((track) => track.readyState === "live" && track.enabled);
      if (!track) return this.end("no_device");
      for (const format of supported) {
        try {
          this.recorder = new Recorder(stream, {
            mimeType: format,
            audioBitsPerSecond: 32000,
          });
          this.mime = this.recorder.mimeType || format;
          break;
        } catch (error) {
          if (captureError(error) !== "unsupported") throw error;
        }
      }
      const recorder = this.recorder;
      if (!recorder) {
        this.end("unsupported");
        return;
      }
      track.onended = () => this.end("interrupted");
      track.onmute = track.onunmute = () => {
        if (this.state.phase === "recording")
          this.update({ ...this.state, muted: track.muted });
      };
      recorder.onerror = () => this.end("interrupted");
      recorder.ondataavailable = ({ data }) => {
        if (this.ended || !data.size) return;
        this.bytes += data.size;
        if (this.bytes > MAX_BYTES) {
          this.end("size");
          return;
        }
        this.chunks.push(data);
        // Leave headroom for the last chunk on variable-rate encoders.
        if (this.bytes >= 600_000) this.finish(false);
      };
      recorder.onstop = () => {
        if (this.ended) return;
        if (this.state.phase !== "stopping") {
          this.end("interrupted");
          return;
        }
        this.dispose();
        if (!this.bytes) this.end("invalid_audio");
        else if (this.submit) void this.transcribe();
        else this.update({ phase: "ready" });
      };
      // start() changes state synchronously. An unmuted track can be silent
      // for any length of time. Neither volume nor the first encoded chunk
      // is a reason to hold back the timer or the stop button.
      recorder.start(100);
      if (this.ended) return;
      if (recorder.state !== "recording") return this.end("interrupted");
      this.update({
        phase: "recording",
        startedAt: performance.now(),
        muted: track.muted,
      });
      if (this.ended) return;
      if (target.mode === "local" && target.preview) {
        if (
          this.meter.canPreview &&
          typeof globalThis.crypto?.getRandomValues === "function"
        ) {
          this.preview = new Preview(
            this.query,
            selection(target),
            target.preview,
            (text) => this.showPreview(text),
          );
        } else this.showPreview();
      }
      this.meter.connect(stream, track, this.preview);
      this.timer = setTimeout(() => this.finish(false), MAX_MS);
    } catch (error) {
      this.end(captureError(error));
    }
  }

  level() {
    return this.state.phase === "recording" ? (this.meter.read() ?? 0) : 0;
  }

  // Some mobile pickers put the WebView in the background. Keep the audio
  // already recorded, but never capture microphone input while hidden.
  suspendForPicker() {
    if (this.state.phase === "requesting") {
      this.cancel();
      return;
    }
    if (this.state.phase !== "recording" || !this.stream || !this.recorder)
      return;
    const recorder = this.recorder;
    const tracks = this.stream.getTracks().filter((track) => track.enabled);
    for (const track of tracks) track.enabled = false;
    try {
      recorder.pause();
    } catch {
      this.finish(false);
      return;
    }
    return () => {
      if (
        this.ended ||
        this.state.phase !== "recording" ||
        this.recorder !== recorder
      )
        return;
      try {
        recorder.resume();
        for (const track of tracks) track.enabled = true;
      } catch {
        this.finish(false);
      }
    };
  }

  stop() {
    if (this.ended) return;
    if (this.state.phase === "requesting") this.cancel();
    else if (this.state.phase === "ready") void this.transcribe();
    else this.finish(true);
  }

  cancel() {
    this.end();
  }

  private finish(submit: boolean) {
    if (this.ended || this.state.phase !== "recording" || !this.recorder)
      return;
    this.submit = submit;
    this.update({ phase: "stopping" });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.end("interrupted"), 5000);
    try {
      this.recorder.stop();
      this.releaseStream();
    } catch {
      this.end("interrupted");
    }
  }

  private async transcribe() {
    this.update({ phase: "transcribing" });
    try {
      const mimeType = (this.chunks[0]?.type || this.mime)
        .split(";")[0]
        .trim()
        .toLowerCase();
      const blob = new Blob(this.chunks);
      this.chunks = [];
      if (!formats.includes(mimeType) || !blob.size || blob.size > MAX_BYTES) {
        this.end("invalid_audio");
        return;
      }
      const audio = encode(new Uint8Array(await blob.arrayBuffer()));
      if (this.ended) return;
      const { target } = this;
      const payload: Record<string, string> = { audio, mimeType };
      if (target.mode === "local") Object.assign(payload, selection(target));
      if (this.preview) payload.previewSession = this.preview.session;
      const reply = await this.query(
        target.mode === "local" ? "voice.transcribeLocal" : "voice.transcribe",
        payload,
      );
      if (this.ended) return;
      const result = transcript(reply);
      if ("error" in result) this.end(result.error);
      else {
        this.insert(result.text);
        this.end();
      }
    } catch (error) {
      const reason = codeOf(error);
      this.end(
        reason === "offline" || reason === "busy"
          ? reason
          : reason === "outcome_unknown"
            ? "unknown"
            : "failed",
      );
    }
  }

  private releaseStream() {
    this.preview?.close();
    this.meter.close();
    if (this.stream) release(this.stream);
    this.stream = undefined;
  }

  private dispose() {
    clearTimeout(this.timer);
    const recorder = this.recorder;
    this.recorder = undefined;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        // Some recorders reject stop() after the audio device disconnects.
      }
    }
    this.releaseStream();
  }

  private end(error?: Failure) {
    if (this.ended) return;
    this.ended = true;
    this.dispose();
    this.chunks = [];
    this.update(error ? { phase: "error", error } : { phase: "idle" });
  }
}
