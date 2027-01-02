import { expect, test } from "bun:test";
import { type FrameProcessor, InputFrames } from "../frames";
import { Preview, RATE } from "../preview";
import type { Query } from "../rpc";
import { atPreviewRate } from "../tap";

test("hardware-rate input preserves the onset and clock across callback boundaries", () => {
  for (const rate of [44100, 48000, 16000]) {
    const convert = atPreviewRate(rate);
    const pcm = new Float32Array(rate * 3).fill(0.5);
    pcm[0] = 1;
    const output: number[] = [];
    for (let i = 0; i < pcm.length; i += 1024)
      output.push(...convert(pcm.subarray(i, i + 1024)));
    expect(output.length).toBe(3 * RATE);
    expect(output[0]).toBeCloseTo(0.5 + (0.5 * RATE) / rate);
    expect(output.slice(1).every((sample) => sample === 0.5)).toBe(true);
  }
});

function live(mode: "window" | "stream" = "stream") {
  const packets: Record<string, unknown>[] = [];
  const frames: ReturnType<typeof Promise.withResolvers<unknown>>[] = [];
  const changes: (string | undefined)[] = [];
  const query = (async (method: string, params: Record<string, unknown>) => {
    if (method !== "voice.transcribeLocal") throw Error(method);
    packets.push(params);
    if (params.preview === "open") return { ok: true };
    if (params.preview === "close") return { ok: true };
    const frame = Promise.withResolvers<unknown>();
    frames.push(frame);
    return frame.promise;
  }) as Query;
  const preview = new Preview(
    query,
    { model: "model", language: "ru" },
    mode,
    (text) => changes.push(text),
  );
  return { packets, frames, changes, preview };
}

test("direct track input mixes channels from frame zero and releases frames on stop", async () => {
  const { preview, packets, frames, changes } = live();
  const track = {} as MediaStreamTrack;
  let releases = 0;
  let cancelled = 0;
  const Processor: FrameProcessor = class {
    constructor(options: { track: MediaStreamTrack }) {
      expect(options.track).toBe(track);
    }
    readable = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 32; i++) {
          controller.enqueue({
            sampleRate: 44100,
            numberOfFrames: 441,
            numberOfChannels: 2,
            copyTo(data: Float32Array, { planeIndex }: { planeIndex: number }) {
              data.fill(i === 0 && planeIndex === 1 ? 1 : 0);
            },
            close: () => {
              releases++;
            },
          });
        }
      },
      cancel() {
        cancelled++;
      },
    });
  };
  const input = new InputFrames(Processor, track);
  const listening = input.listen(preview);
  await expect.poll(() => frames.length).toBe(1);
  expect(releases).toBe(32);
  expect(input.read()).toBeGreaterThan(0);
  expect(input.read()).toBe(0);
  const pcm = Buffer.from(packets[1].pcm as string, "base64");
  expect(pcm.readInt16LE(0)).toBe(16384);
  expect(pcm.readInt16LE(2 * 159)).toBe(16384);
  expect(pcm.readInt16LE(2 * 160)).toBe(0);
  preview.close();
  input.close();
  input.close();
  await listening;
  frames[0].resolve({ partial: "late" });
  expect(cancelled).toBe(1);
  expect(changes).toEqual([]);
});

test("buffer from the first sample, serialize frames, replace hypotheses and ignore late replies", async () => {
  const { preview, packets, frames, changes } = live();
  const first = new Float32Array(5120);
  first.set([-1, 1, 0, 0.5]);
  preview.push(first);
  await Bun.sleep(0);
  expect(packets[0]).toEqual({
    model: "model",
    language: "ru",
    session: preview.session,
    preview: "open",
  });
  expect(packets[1]).toMatchObject({
    session: preview.session,
    preview: "feed",
    sequence: 0,
  });
  const bytes = Buffer.from(packets[1].pcm as string, "base64");
  expect(bytes.length).toBe(10240);
  expect([...bytes.subarray(0, 8)]).toEqual([0, 128, 255, 127, 0, 0, 0, 64]);
  preview.push(first);
  preview.push(first);
  expect(frames).toHaveLength(1);
  frames[0].resolve({ partial: " one " });
  await Bun.sleep(0);
  expect(changes).toEqual(["one"]);
  expect(packets[2].sequence).toBe(1);
  expect(atob(packets[2].pcm as string)).toHaveLength(20480);
  frames[1].resolve({ partial: "revised" });
  await Bun.sleep(0);
  preview.push(first);
  preview.close();
  preview.close();
  frames[2].resolve({ partial: "late" });
  await Bun.sleep(0);
  expect(changes).toEqual(["one", "revised"]);
  expect(packets.filter((p) => p.preview === "close")).toEqual([
    { preview: "close", session: preview.session },
  ]);
});

test("phrase mode accumulates 800 ms and abandons a stalled preview without unbounded buffering", async () => {
  const { preview, packets, frames, changes } = live("window");
  preview.push(new Float32Array(12799));
  await Bun.sleep(0);
  expect(frames).toHaveLength(0);
  preview.push(new Float32Array(1));
  expect(frames).toHaveLength(1);
  preview.push(new Float32Array(4 * RATE + 1));
  preview.push(new Float32Array(RATE));
  frames[0].resolve({ partial: "stale" });
  await Bun.sleep(0);
  expect(changes).toEqual([undefined]);
  expect(packets.map((p) => p.preview)).toEqual(["open", "feed", "close"]);
});

test("failed or ambiguous replies never trigger another feed, a final pass or cloud transcription", async () => {
  for (const error of [false, true]) {
    const { preview, packets, frames, changes } = live();
    preview.push(new Float32Array(RATE));
    await Bun.sleep(0);
    if (error) frames[0].reject({ code: "outcome_unknown" });
    else frames[0].resolve({ error: "busy" });
    await Bun.sleep(0);
    preview.push(new Float32Array(RATE));
    expect(changes).toEqual([undefined]);
    expect(packets.map((p) => p.preview)).toEqual(["open", "feed", "close"]);
  }
});
