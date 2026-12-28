import { type Dispatch, isObject, type Json } from "@inf.codes/plugin-sdk";
import { type AudioEnvironment, VoiceLevel } from "./level";
import { type Language, languagesFor } from "./preferences";

export type VoiceTarget =
  { mode: "codex" } | { mode: "local"; model: string; language: Language };

const MAX_BYTES = 680_000;
const MAX_MS = 120_000;
const INPUT_TIMEOUT_MS = 5000;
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

export type CaptureState =
  | {
      phase:
        | "idle"
        | "requesting"
        | "preparing"
        | "stopping"
        | "ready"
        | "transcribing";
    }
  | { phase: "recording"; startedAt: number }
  | { phase: "error"; error: Failure };

export function transcript(
  reply: Json,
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

async function base64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  }
  return btoa(binary);
}

function release(stream: MediaStream) {
  for (const track of stream.getTracks()) {
    track.onended = null;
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
  private probe?: ReturnType<typeof setInterval>;
  private encoderStarted = false;
  private receivedInput = false;
  private chunks: Blob[] = [];
  private bytes = 0;
  private mime = "";
  private ended = false;
  private submit = false;

  constructor(
    private readonly nodeId: string,
    private readonly dispatch: Dispatch,
    private readonly changed: (next: CaptureState) => void,
    private readonly insert: (text: string) => void,
    private readonly target: VoiceTarget,
    private readonly browser: Environment = globalThis,
  ) {}

  private update(state: CaptureState) {
    this.state = state;
    this.changed(state);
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

      const request = devices.getUserMedia({
        audio: {
          channelCount: { ideal: 1 },
          // Prefer the original input over speech processing that can gate
          // the start of quiet words. Unsupported preferences are optional.
          echoCancellation: { ideal: false },
          noiseSuppression: { ideal: false },
          autoGainControl: { ideal: false },
        },
        video: false,
      });
      this.meter.open(this.browser);
      const stream = await request;
      if (this.ended) {
        release(stream);
        return;
      }
      this.stream = stream;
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
      for (const track of stream.getTracks())
        track.onended = () => this.end("interrupted");
      recorder.onerror = () => this.end("interrupted");
      recorder.onstart = () => {
        this.encoderStarted = true;
        this.checkInput();
      };
      recorder.ondataavailable = ({ data }) => {
        if (this.ended || !data.size) return;
        this.bytes += data.size;
        if (this.bytes > MAX_BYTES) {
          this.end("size");
          return;
        }
        this.chunks.push(data);
        this.checkInput();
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
      // Capture the original track immediately. The meter never gates the
      // encoder, including during startup and while AudioContext is suspended.
      recorder.start(250);
      if (this.ended) return;
      const deadline = performance.now() + INPUT_TIMEOUT_MS;
      this.meter.connect(stream);
      this.probe = setInterval(
        () => this.checkInput(performance.now() >= deadline),
        20,
      );
      // Limit the entire encoded file, including the buffered lead-in.
      this.timer = setTimeout(() => this.finish(false), MAX_MS);
      this.update({ phase: "preparing" });
      this.checkInput();
    } catch (error) {
      this.end(captureError(error));
    }
  }

  private checkInput(timedOut = false) {
    if (this.state.phase !== "preparing") return;
    const live = this.stream
      ?.getTracks()
      .some(
        (track) => track.readyState === "live" && track.enabled && !track.muted,
      );
    const level = this.meter.read();
    // A recorder can start and even encode zeros before the device is ready.
    // Do not wait for speech. Any nonzero sample, however quiet, is enough.
    // Without a meter, require progress beyond a possible container header.
    // A genuinely silent, live track also gets this fallback at the deadline.
    if (live && level) this.receivedInput = true;
    const started = this.encoderStarted || this.bytes > 0;
    const fallback =
      (level === undefined || timedOut) && this.chunks.length > 1;
    if (
      live &&
      this.recorder?.state === "recording" &&
      ((started && this.receivedInput) || fallback)
    ) {
      clearInterval(this.probe);
      this.update({ phase: "recording", startedAt: performance.now() });
    } else if (timedOut) this.end("interrupted");
  }

  level() {
    return this.state.phase === "recording" ? (this.meter.read() ?? 0) : 0;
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
    if (
      this.ended ||
      (this.state.phase !== "recording" && this.state.phase !== "preparing") ||
      !this.recorder
    )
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
      const audio = await base64(blob);
      if (this.ended) return;
      const { target } = this;
      const payload: Record<string, Json> = { audio, mimeType };
      if (target.mode === "local") {
        payload.model = target.model;
        if (languagesFor(target.model).includes(target.language))
          payload.language = target.language;
      }
      const reply = await this.dispatch(this.nodeId, {
        plugin: "voice",
        action: target.mode === "local" ? "transcribeLocal" : "transcribe",
        payload,
      });
      if (this.ended) return;
      const result = transcript(reply);
      if ("error" in result) this.end(result.error);
      else {
        this.insert(result.text);
        this.end();
      }
    } catch (reason) {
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
    clearInterval(this.probe);
    this.meter.close();
    if (this.stream) release(this.stream);
    this.stream = undefined;
  }

  private dispose() {
    clearTimeout(this.timer);
    const recorder = this.recorder;
    this.recorder = undefined;
    if (recorder) {
      recorder.onstart = null;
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
