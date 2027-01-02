import { expect, test } from "bun:test";
import { type CaptureState, VoiceSession } from "../recording";
import type { Query } from "../rpc";

function mic(meter = true) {
  const events: string[] = [];
  let stopped = 0;
  let sample = 0;
  const track = {
    readyState: "live",
    enabled: true,
    muted: false,
    stop: () => {
      stopped++;
    },
    onmute: null as (() => void) | null,
    onunmute: null as (() => void) | null,
  };
  const stream = { getTracks: () => [track] };
  const permission = Promise.withResolvers<typeof stream>();
  const final = Promise.withResolvers<Record<string, unknown>>();
  const open = Promise.withResolvers<object>();
  const requests: string[] = [];
  let recorder: Recorder;
  class Recorder {
    static isTypeSupported(mime: string) {
      return mime === "audio/webm";
    }
    state = "inactive";
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    start(interval: number) {
      recorder = this;
      this.state = "recording";
      events.push(`capture:${interval}`);
      // A WebView can already deliver samples before dispatching onstart.
    }
    write(data: string) {
      this.ondataavailable?.({
        data: new Blob([data], { type: "audio/webm" }),
      });
    }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => {
        this.write("end");
        this.onstop?.();
      });
    }
  }
  class Context {
    state = "running";
    sampleRate = 16000;
    constructor() {
      events.push("context");
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createAnalyser() {
      return {
        fftSize: 32,
        getFloatTimeDomainData: (arr: Float32Array) => arr.fill(sample),
        disconnect() {},
      };
    }
    createScriptProcessor() {
      return { connect() {}, disconnect() {} };
    }
    async close() {
      this.state = "closed";
    }
  }
  const browser = {
    navigator: {
      mediaDevices: {
        getUserMedia: () => {
          events.push("request");
          return permission.promise;
        },
      },
    },
    MediaRecorder: Recorder,
    AudioContext: meter ? Context : undefined,
  } as unknown as ConstructorParameters<typeof VoiceSession>[4];
  const states: CaptureState[] = [];
  const inserted: string[] = [];
  const query = (async (method: string, params: Record<string, unknown>) => {
    requests.push(`${method}/${params.preview ?? "final"}`);
    if (params.preview === "open") return open.promise;
    if (params.preview === "close") return new Promise(() => {});
    final.resolve(params);
    return { text: "final" };
  }) as Query;
  const session = new VoiceSession(
    query,
    (s) => states.push(s),
    (s) => inserted.push(s),
    {
      mode: "local",
      model: "tinyasr-en-ru-uk",
      language: "ru",
      preview: "stream",
    },
    browser,
  );
  return {
    session,
    track,
    events,
    states,
    requests,
    inserted,
    open,
    stopped: () => stopped,
    grant: () => permission.resolve(stream),
    write: (part: string) => recorder.write(part),
    final: final.promise,
    input: (value: number) => {
      sample = value;
      track.onunmute?.();
    },
  };
}

test("the recording UI starts on grant even in silence before onstart or any chunk", async () => {
  const p = mic();
  const start = p.session.start();
  expect(p.events).toEqual(["request", "context"]);
  p.grant();
  await start;
  expect(p.events.at(-1)).toBe("capture:100");
  expect(p.states.map((s) => s.phase)).toEqual(["requesting", "recording"]);
  expect(p.session.level()).toBe(0);
  p.write("header");
  p.write("first");
  p.input(1e-7);
  expect(p.session.level()).toBeGreaterThan(0);
  p.write("second");
  p.session.stop();
  expect(p.stopped()).toBe(1);
  const reply = await p.final;
  expect(reply).toEqual({
    previewSession: expect.stringMatching(/^[a-f0-9]{32}$/),
    model: "tinyasr-en-ru-uk",
    language: "ru",
    audio: btoa("headerfirstsecondend"),
    mimeType: "audio/webm",
  });
  p.open.resolve({ ok: true });
  await Bun.sleep(0);
  expect(p.requests).toEqual([
    "voice.transcribeLocal/open",
    "voice.transcribeLocal/final",
    "voice.transcribeLocal/close",
  ]);
  expect(p.inserted).toEqual(["final"]);
  expect(p.states.at(-1)).toEqual({ phase: "idle" });
});

test("muting a live microphone shows its real status without resetting the timer", async () => {
  const p = mic();
  p.track.muted = true;
  p.grant();
  await p.session.start();
  const initial = p.states.at(-1);
  expect(initial).toMatchObject({ phase: "recording", muted: true });
  p.track.muted = false;
  p.track.onunmute?.();
  expect(p.states.at(-1)).toEqual({ ...initial, muted: false });
  p.track.muted = true;
  p.track.onmute?.();
  expect(p.states.at(-1)).toEqual(initial);
  p.session.cancel();
  expect(p.track.onunmute).toBeNull();
  expect(p.track.onmute).toBeNull();
});

test("no Web Audio still captures every chunk without opening a preview", async () => {
  const p = mic(false);
  p.grant();
  await p.session.start();
  expect(p.states.at(-1)).toMatchObject({ phase: "recording", partial: null });
  expect(p.requests).toEqual([]);
  p.write("first");
  p.session.stop();
  const payload = await p.final;
  expect(payload.previewSession).toBeUndefined();
  expect(atob(payload.audio as string)).toBe("firstend");
  expect(p.requests).toEqual(["voice.transcribeLocal/final"]);
});

test("a missing or disabled live track is never presented as recording", async () => {
  for (const disabled of [true, false]) {
    const p = mic();
    if (disabled) p.track.enabled = false;
    else p.track.readyState = "ended";
    p.grant();
    await p.session.start();
    expect(p.states).toEqual([
      { phase: "requesting" },
      { phase: "error", error: "no_device" },
    ]);
    expect(p.stopped()).toBe(1);
    expect(p.requests).toEqual([]);
  }
});

test("cancel while permission is pending releases the late track without recording", async () => {
  const p = mic();
  const start = p.session.start();
  p.session.cancel();
  p.grant();
  await start;
  expect(p.events).toEqual(["request", "context"]);
  expect(p.stopped()).toBe(1);
  expect(p.requests).toEqual([]);
  expect(p.inserted).toEqual([]);
});

test("a fast stop in silence retains the last chunk even when close never replies", async () => {
  const p = mic();
  p.grant();
  p.open.resolve({ ok: true });
  await p.session.start();
  p.write("start");
  p.session.stop();
  p.session.stop();
  expect(atob((await p.final).audio as string)).toBe("startend");
  expect(p.requests).toEqual([
    "voice.transcribeLocal/open",
    "voice.transcribeLocal/close",
    "voice.transcribeLocal/final",
  ]);
  expect(p.stopped()).toBe(1);
});

test("cancelling while the recorder drains ignores its late chunk", async () => {
  const p = mic();
  p.grant();
  p.open.resolve({ ok: true });
  await p.session.start();
  p.input(0.1);
  p.write("will not be sent");
  p.session.stop();
  p.session.cancel();
  await Bun.sleep(0);
  expect(p.stopped()).toBe(1);
  expect(p.inserted).toEqual([]);
  expect(p.requests).toEqual([
    "voice.transcribeLocal/open",
    "voice.transcribeLocal/close",
  ]);
});
