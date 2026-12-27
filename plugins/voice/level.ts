export interface AudioEnvironment {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
}

// Sample the same, already-authorized stream as MediaRecorder. The graph
// deliberately has no connection to the speakers and owns no media tracks.
export class VoiceLevel {
  private source?: MediaStreamAudioSourceNode;
  private analyser?: AnalyserNode;
  private context?: AudioContext;
  private samples?: Uint8Array<ArrayBuffer>;

  connect(stream: MediaStream, browser: AudioEnvironment) {
    try {
      const Context = browser.AudioContext ?? browser.webkitAudioContext;
      if (!Context) return;
      const context = new Context();
      this.context = context;
      this.source = context.createMediaStreamSource(stream);
      this.analyser = context.createAnalyser();
      this.samples = new Uint8Array(this.analyser.fftSize);
      this.source.connect(this.analyser);
      if (context.state === "suspended") {
        void context.resume().catch(() => this.close());
      }
    } catch {
      // Web Audio support is optional. Recording works independently.
      this.close();
    }
  }

  read() {
    const { analyser, samples } = this;
    if (!analyser || !samples?.length) return 0;
    try {
      if (this.context?.state !== "running") return 0;
      analyser.getByteTimeDomainData(samples);
      let energy = 0;
      for (const sample of samples) {
        const amplitude = (sample - 128) / 128;
        energy += amplitude * amplitude;
      }
      // A square-root response keeps quiet speech visible while silence
      // remains exactly zero. RMS is already normalized to the input range.
      return Math.sqrt(Math.sqrt(energy / samples.length));
    } catch {
      this.close();
      return 0;
    }
  }

  close() {
    const { source, analyser, context } = this;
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
