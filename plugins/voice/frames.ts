import type { Preview } from "./preview";
import { atPreviewRate } from "./tap";

// This WebCodecs API is not exposed on Window in every WebView. Some
// implementations only accept video tracks, so construction can also fail.
interface Frame {
  sampleRate: number;
  numberOfFrames: number;
  numberOfChannels: number;
  copyTo(
    data: Float32Array,
    options: { planeIndex: number; format: "f32-planar" },
  ): void;
  close(): void;
}

export type FrameProcessor = new (options: {
  track: MediaStreamTrack;
  maxBufferSize: number;
}) => { readable: ReadableStream<Frame> };

// Read the recorder's own track without waiting for the audio output
// device to wake up. Keep only the peak RMS between meter repaints.
export class InputFrames {
  private readonly reader: ReadableStreamDefaultReader<Frame>;
  private closed = false;
  private power = 0;

  constructor(Processor: FrameProcessor, track: MediaStreamTrack) {
    this.reader = new Processor({
      track,
      maxBufferSize: 32,
    }).readable.getReader();
  }

  async listen(preview?: Preview) {
    let rate = 0;
    let convert: ReturnType<typeof atPreviewRate> | undefined;
    let mono = new Float32Array();
    let extra = new Float32Array();
    try {
      while (!this.closed) {
        const { done, value: frame } = await this.reader.read();
        if (done) break;
        try {
          if (this.closed) return;
          const length = frame.numberOfFrames;
          const channels = frame.numberOfChannels;
          if (!length || !channels) continue;
          if (mono.length !== length) mono = new Float32Array(length);
          frame.copyTo(mono, { planeIndex: 0, format: "f32-planar" });
          if (channels > 1) {
            if (extra.length !== length) extra = new Float32Array(length);
            for (let planeIndex = 1; planeIndex < channels; planeIndex++) {
              frame.copyTo(extra, { planeIndex, format: "f32-planar" });
              for (let i = 0; i < length; i++) mono[i] += extra[i];
            }
            for (let i = 0; i < length; i++) mono[i] /= channels;
          }
          let energy = 0;
          for (const sample of mono) energy += sample * sample;
          this.power = Math.max(this.power, energy / length);
          if (preview) {
            if (!convert || frame.sampleRate !== rate) {
              rate = frame.sampleRate;
              convert = atPreviewRate(rate);
            }
            preview.push(convert(mono));
          }
        } finally {
          frame.close();
        }
      }
    } catch {
      // Losing a preview cannot invalidate the independent recording.
    } finally {
      if (!this.closed) preview?.fail();
      this.close();
    }
  }

  read() {
    const level = Math.sqrt(Math.sqrt(this.power));
    this.power = 0;
    return level;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    void this.reader.cancel().catch(() => {});
  }
}
