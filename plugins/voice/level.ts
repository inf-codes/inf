import { type FrameProcessor, InputFrames } from "./frames";
import { type Preview, RATE } from "./preview";
import { VoiceTap } from "./tap";

export interface AudioEnvironment {
  MediaStreamTrackProcessor?: FrameProcessor;
  AudioData?: unknown;
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
}

// The meter and optional preview sample the same authorized stream as the
// recorder. Neither owns a track or plays microphone audio.
export class VoiceLevel {
  private direct?: { browser: AudioEnvironment; Processor: FrameProcessor };
  private input?: InputFrames;
  private source?: MediaStreamAudioSourceNode;
  private analyser?: AnalyserNode;
  private context?: AudioContext;
  private samples?: Float32Array<ArrayBuffer>;
  private tap?: VoiceTap;
  private preview?: Preview;

  get canPreview() {
    return !!this.direct || !!this.tap;
  }

  // Resume inside the user gesture. Waiting for the permission prompt first
  // can leave Web Audio suspended in WebKit. There is no input source yet.
  open(browser: AudioEnvironment, preview = false) {
    if (browser.AudioData && browser.MediaStreamTrackProcessor) {
      this.direct = { browser, Processor: browser.MediaStreamTrackProcessor };
      return;
    }
    this.openContext(browser, preview);
  }

  private openContext(browser: AudioEnvironment, preview: boolean) {
    try {
      const Context = browser.AudioContext ?? browser.webkitAudioContext;
      if (!Context) return;
      let context: AudioContext;
      try {
        context = new Context({
          latencyHint: "interactive",
          ...(preview && { sampleRate: RATE }),
        });
      } catch {
        // Some WebViews can only open at the hardware rate.
        context = new Context();
      }
      this.context = context;
      if (context.state === "suspended") {
        void context.resume().catch(() => {
          this.preview?.fail();
          this.close();
        });
      }
      if (preview) {
        this.tap = new VoiceTap();
        void this.tap.prepare(context).catch(() => {});
      }
    } catch {
      // Web Audio support is optional. Recording works independently.
      this.close();
    }
  }

  connect(stream: MediaStream, track: MediaStreamTrack, preview?: Preview) {
    if (this.direct) {
      const { browser, Processor } = this.direct;
      try {
        this.input = new InputFrames(Processor, track);
        void this.input.listen(preview);
        return;
      } catch {
        this.openContext(browser, !!preview);
      }
    }
    const { context } = this;
    if (!context) return preview?.fail();
    this.preview = preview;
    try {
      this.source = context.createMediaStreamSource(stream);
      this.analyser = context.createAnalyser();
      this.samples = new Float32Array(this.analyser.fftSize);
      this.source.connect(this.analyser);
      if (preview) this.tap?.connect(context, this.source, preview);
    } catch {
      preview?.fail();
      this.close();
    }
  }

  // Distinguish a missing meter from digital silence. Byte samples would
  // quantize quiet input to zero, including the leading edge of a word.
  read() {
    if (this.input) return this.input.read();
    const { analyser, samples } = this;
    if (!analyser || !samples?.length) return;
    try {
      if (this.context?.state !== "running") return 0;
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (const sample of samples) energy += sample * sample;
      // A square-root response keeps quiet speech visible while silence
      // remains exactly zero. RMS is already normalized to the input range.
      return Math.sqrt(Math.sqrt(energy / samples.length));
    } catch {
      this.preview?.fail();
      this.close();
    }
  }

  close() {
    this.input?.close();
    this.input = undefined;
    this.direct = undefined;
    const { source, analyser, context } = this;
    try {
      this.tap?.close();
    } catch {
      // The audio thread may have already stopped.
    }
    this.tap = undefined;
    this.preview = undefined;
    this.context = undefined;
    this.analyser = undefined;
    this.source = undefined;
    this.samples = undefined;
    for (const node of [source, analyser]) {
      try {
        node?.disconnect();
      } catch {
        // A webview may already have disconnected its graph on suspension.
      }
    }
    try {
      if (context && context.state !== "closed") {
        void context.close().catch(() => {});
      }
    } catch {
      // A failed visualizer must never prevent release of the microphone.
    }
  }
}
