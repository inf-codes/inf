import { type Preview, RATE } from "./preview";

// Let Web Audio resample once. The recorder still encodes the original track
// independently. Keep an explicitly silent output connected so WebViews
// keep pulling audio even when the microphone panel is the only consumer.
const processor = `
class VoiceTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(1280);
    this.offset = 0;
  }
  process(inputs, outputs) {
    outputs[0][0].fill(0);
    const input = inputs[0][0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      this.samples[this.offset++] = input[i];
      if (this.offset === this.samples.length) {
        this.port.postMessage(this.samples);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("voice-tap", VoiceTap);
`;

// A hardware-only WebView can ignore the requested context rate. Average
// each output interval, carrying fractional samples across callbacks so
// 44.1 and 48 kHz devices keep the same clock as the original recording.
export function atPreviewRate(rate: number) {
  if (!Number.isSafeInteger(rate) || rate < 8000)
    throw Error("Invalid sample rate");
  let used = 0;
  let sum = 0;
  return (input: Float32Array) => {
    if (rate === RATE) return input;
    const output = new Float32Array(
      Math.floor((used + input.length * RATE) / rate),
    );
    let index = 0;
    for (const sample of input) {
      let left = RATE;
      while (left > 0) {
        const weight = Math.min(left, rate - used);
        sum += sample * weight;
        left -= weight;
        used += weight;
        if (used === rate) {
          output[index++] = sum / rate;
          used = sum = 0;
        }
      }
    }
    return output;
  };
}

export class VoiceTap {
  private worklet?: AudioWorkletNode;
  private fallback?: ScriptProcessorNode;
  private attached = false;
  private closed = false;

  async prepare(context: AudioContext) {
    if (!context.audioWorklet || context.sampleRate !== RATE) return;
    const url = URL.createObjectURL(
      new Blob([processor], { type: "text/javascript" }),
    );
    try {
      await context.audioWorklet.addModule(url);
      if (this.closed || this.attached) return;
      const worklet = new AudioWorkletNode(context, "voice-tap", {
        channelCount: 1,
        channelCountMode: "explicit",
        outputChannelCount: [1],
      });
      worklet.connect(context.destination);
      this.worklet = worklet;
    } catch {
      // Some embedded WebViews do not allow worklet modules.
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  connect(
    context: AudioContext,
    source: MediaStreamAudioSourceNode,
    preview: Preview,
  ) {
    this.attached = true;
    try {
      if (this.worklet) {
        this.worklet.port.onmessage = ({ data }) => preview.push(data);
        this.worklet.onprocessorerror = () => preview.fail();
        source.connect(this.worklet);
      } else {
        // A fast permission grant can beat addModule. Attach synchronously
        // instead of losing the beginning while a module downloads/compiles.
        const tap = context.createScriptProcessor(1024, 1, 1);
        const convert = atPreviewRate(context.sampleRate);
        this.fallback = tap;
        tap.onaudioprocess = (event) => {
          event.outputBuffer.getChannelData(0).fill(0);
          preview.push(convert(event.inputBuffer.getChannelData(0)));
        };
        source.connect(tap);
        tap.connect(context.destination);
      }
    } catch {
      preview.fail();
      this.close();
    }
  }

  close() {
    this.closed = true;
    if (this.worklet) {
      this.worklet.port.onmessage = null;
      this.worklet.onprocessorerror = null;
      this.worklet.port.close();
      this.worklet.disconnect();
    }
    if (this.fallback) {
      this.fallback.onaudioprocess = null;
      this.fallback.disconnect();
    }
    this.worklet = undefined;
    this.fallback = undefined;
  }
}
