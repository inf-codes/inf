import { expect, jest, mock, test } from "bun:test";
import { i18n, registerTranslations } from "@inf.codes/i18n";
import {
  type Action,
  type Json,
  mergeState,
  PluginHost,
  PluginSlot,
  settingsPages,
} from "@inf.codes/plugin-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposerContext } from "../chats/model";
import { General } from "../settings/general";
import voice from "./index";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { readModels } from "./models";
import {
  createVoiceStore,
  installedModels,
  languagesFor,
  selectedLanguage,
  selectedModel,
} from "./preferences";
import {
  type CaptureState,
  transcript,
  VoiceSession,
  type VoiceTarget,
} from "./recording";

registerTranslations("voice", { en, ru });

test("voice has its own page, leaves General alone and requests nothing by default", () => {
  const dispatch = mock(async () => null);
  const scope = {
    online: true,
    locked: false,
    nodeId: "computer",
    bind: () => () => {},
    voiceBusy: mock(() => {}),
    insert: mock(() => {}),
  };
  const chats = {
    id: "chats",
    Component: () => (
      <ComposerContext value={scope}>
        <PluginSlot name="voice" />
      </ComposerContext>
    ),
  };
  const html = renderToStaticMarkup(
    <PluginHost
      dispatch={dispatch}
      state={mergeState({ local: null, nodes: {} })}
      plugins={[{ id: "settings", Component: General }, chats, voice]}
    />,
  );
  expect(voice.slot).toBe("chat-composer.voice");
  expect(html).not.toContain(i18n.t("title", { ns: "voice" }));
  const [page] = settingsPages([voice]);
  expect(page.key).toBe("voice/dictation");
  expect(page.title).toEqual({ ru: ru.title, en: en.title });
  const settings = renderToStaticMarkup(
    <page.Component
      dispatch={dispatch}
      state={mergeState({ local: null, nodes: {} })}
      id="voice"
      page="dictation"
    />,
  );
  expect(settings).toContain(i18n.t("off", { ns: "voice" }));
  expect(settings).toContain(i18n.t("local", { ns: "voice" }));
  expect(settings).toContain("Codex");
  expect(html).not.toMatch(/data-icon="microphone(-slash)?"/);
  expect(dispatch).not.toHaveBeenCalled();
  expect(scope.insert).not.toHaveBeenCalled();
  expect(scope.voiceBusy).not.toHaveBeenCalled();
});

test("voice modes are opt-in and storage failures stay local", () => {
  const values = new Map([["inf.codes.voice", "other"]]);
  const browser = {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    },
  };
  const store = createVoiceStore(browser);
  const changed = mock(() => {});
  const unsubscribe = store.subscribe(changed);
  expect(store.get()).toBe("off");
  store.set("codex");
  store.set("codex");
  expect(changed).toHaveBeenCalledTimes(1);
  expect(createVoiceStore(browser).get()).toBe("codex");
  unsubscribe();
  store.set("local");
  store.choose("laptop", "whisper-tiny", "ru");
  store.choose("work", "parakeet-tdt-0.6b-v3-int8");
  const restored = createVoiceStore(browser);
  expect(restored.get()).toBe("local");
  expect(restored.preference("laptop")).toEqual({
    model: "whisper-tiny",
    language: "ru",
  });
  expect(restored.preference("work").model).toBe("parakeet-tdt-0.6b-v3-int8");
  expect(restored.preference("other").model).toBeUndefined();
  expect(
    selectedModel(
      installedModels({ installed: [null, "other", "whisper-tiny"] }),
      restored.preference("laptop"),
    ),
  ).toBe("whisper-tiny");
  expect(selectedModel([], restored.preference("work"))).toBeUndefined();
  store.set("off");
  expect(createVoiceStore(browser).get()).toBe("off");
  expect(changed).toHaveBeenCalledTimes(1);
  const restricted = createVoiceStore({
    get localStorage(): Storage {
      throw Error("none");
    },
  });
  expect(restricted.get()).toBe("off");
  restricted.set("codex");
  expect(restricted.get()).toBe("codex");
});

test("the model list only accepts distinct IDs, known states and bounded progress", () => {
  const model = {
    id: "parakeet-tdt-0.6b-v3-int8",
    name: "Parakeet TDT v3",
    licence: "CC-BY-4.0",
    bytes: 100,
    received: 10,
    status: "downloading" as const,
  };
  expect(readModels({ models: [model] })).toEqual([model]);
  expect(readModels({ models: [model, model] })).toBeNull();
  for (const invalid of [
    { id: "../bad" },
    { bytes: 0 },
    { received: 101 },
    { received: -1 },
    { status: "new" },
  ])
    expect(readModels({ models: [{ ...model, ...invalid }] })).toBeNull();
  expect(readModels(null)).toBeNull();
  for (const [lng, messages] of Object.entries({ en, ru })) {
    for (const [id, label] of Object.entries(messages.hintByModel)) {
      expect(i18n.t(`hintByModel.${id}`, { lng, ns: "voice" })).toBe(label);
    }
  }
});

test("TinyASR remembers each pack language per computer without changing Whisper", () => {
  const entries = new Map<string, string>();
  const browser = {
    localStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => {
        entries.set(key, value);
      },
    },
  };
  const local = createVoiceStore(browser);
  const main = "tinyasr-en-ru-uk";
  const other = "tinyasr-fr-de";
  local.choose("mac", "whisper-tiny", "ru");
  local.choose("mac", main);
  expect(selectedLanguage(main, local.preference("mac"))).toBe("auto");
  local.choose("mac", main, "uk");
  local.choose("mac", other, "de");
  local.choose("mac", main, "fr");
  const restored = createVoiceStore(browser);
  expect(restored.preference("mac").model).toBe(main);
  expect(selectedLanguage(main, restored.preference("mac"))).toBe("uk");
  expect(selectedLanguage(other, restored.preference("mac"))).toBe("de");
  expect(selectedLanguage("whisper-tiny", restored.preference("mac"))).toBe(
    "ru",
  );
  expect(selectedLanguage(main, restored.preference("work"))).toBe("auto");
  restored.choose("mac", main, "auto");
  expect(
    selectedLanguage(main, createVoiceStore(browser).preference("mac")),
  ).toBe("auto");
  for (const id of Object.keys(ru.hintByModel).filter((id) =>
    id.startsWith("tinyasr-"),
  )) {
    expect(id.split("-").slice(1).sort()).toEqual([...languagesFor(id)].sort());
    for (const lang of languagesFor(id)) {
      expect(en[lang]).toBeTruthy();
      expect(ru[lang]).toBeTruthy();
    }
  }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const result = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, result };
}

function capture(
  options: {
    mime?: string;
    permission?: Promise<void>;
    denied?: string;
    deferredStart?: boolean;
    finalChunk?: number[];
    stopError?: boolean;
    response?: Promise<Json>;
    context?: typeof AudioContext;
    target?: VoiceTarget;
  } = {},
) {
  const states: CaptureState[] = [];
  const track = {
    readyState: "live",
    enabled: true,
    muted: false,
    stop: mock(() => {}),
    onended: null as null | (() => void),
  };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const request = mock(async () => {
    await options.permission;
    if (options.denied) throw new DOMException("Test", options.denied);
    return stream;
  });
  const reply = deferred<void>();
  const dispatch = mock(
    async (_node: string, _action: Action): Promise<Json> => {
      reply.resolve();
      return options.response ?? { text: "  test transcript  " };
    },
  );
  const insert = mock((_text: string) => {});
  let recorder: Recorder | undefined;
  class Recorder {
    static isTypeSupported(type: string) {
      return type === (options.mime ?? "audio/webm;codecs=opus");
    }
    state = "inactive";
    mimeType: string;
    onstart: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onstop: (() => void) | null = null;
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    constructor(_stream: MediaStream, init: MediaRecorderOptions) {
      this.mimeType = init.mimeType ?? "";
      recorder = this;
    }
    start() {
      this.state = "recording";
      if (!options.deferredStart) this.onstart?.();
    }
    stop() {
      if (options.stopError) throw Error("device lost");
      this.state = "inactive";
      if (options.finalChunk) this.chunk(options.finalChunk);
      queueMicrotask(() => this.onstop?.());
    }
    chunk(bytes: number | number[]) {
      this.ondataavailable?.({
        data: new Blob(
          [
            typeof bytes === "number"
              ? new Uint8Array(bytes)
              : Uint8Array.from(bytes),
          ],
          { type: this.mimeType },
        ),
      });
    }
  }
  const session = new VoiceSession(
    "laptop",
    dispatch,
    (next) => states.push(next),
    insert,
    options.target ?? { mode: "codex" },
    {
      navigator: { mediaDevices: { getUserMedia: request } },
      MediaRecorder: Recorder as unknown as typeof MediaRecorder,
      get AudioContext() {
        return options.context;
      },
    },
  );
  return {
    session,
    states,
    insert,
    request,
    dispatch,
    track,
    submitted: reply.result,
    recorder() {
      if (!recorder) throw Error("Not started");
      return recorder;
    },
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function fakeAudio(
  options: {
    suspend?: boolean;
    resumeAfter?: Promise<void>;
    failConnect?: boolean;
    failRead?: boolean;
  } = {},
) {
  const created = mock(() => {});
  const connect = mock((_node: unknown) => {
    if (options.failConnect) throw new DOMException("Audio blocked");
  });
  const close = mock(async () => {});
  const resume = mock(async () => {
    if (options.resumeAfter) {
      await options.resumeAfter;
      state = "running";
      return;
    }
    throw new DOMException("Audio blocked");
  });
  const disconnectSource = mock(() => {});
  const disconnectAnalyser = mock(() => {});
  let amplitude = 0;
  let state = options.suspend ? "suspended" : "running";
  const analyser = {
    fftSize: 64,
    disconnect: disconnectAnalyser,
    getFloatTimeDomainData: mock((data: Float32Array) => {
      if (options.failRead) throw new DOMException("Device disconnected");
      for (let i = 0; i < data.length; i++)
        data[i] = i % 2 ? amplitude : -amplitude;
    }),
  };
  class Context {
    get state() {
      return state;
    }
    constructor() {
      created();
    }
    createMediaStreamSource() {
      return { connect, disconnect: disconnectSource };
    }
    createAnalyser() {
      return analyser;
    }
    close = close;
    resume = resume;
  }
  return {
    context: Context as unknown as typeof AudioContext,
    created,
    connect,
    close,
    resume,
    analyser,
    disconnectSource,
    disconnectAnalyser,
    setAmplitude(value: number) {
      amplitude = value;
    },
  };
}

test("two seconds of silent input stay buffered before a quiet first syllable starts the clock", async () => {
  const meter = fakeAudio();
  const input = capture({ context: meter.context, finalChunk: [8, 9] });
  jest.useFakeTimers();
  try {
    const start = performance.now();
    await input.session.start();
    expect(input.recorder().state).toBe("recording");
    for (let i = 0; i < 8; i++) {
      input.recorder().chunk([i]);
      jest.advanceTimersByTime(250);
    }
    expect(input.states.map((state) => state.phase)).toEqual([
      "requesting",
      "preparing",
    ]);
    meter.setAmplitude(0.000001);
    jest.advanceTimersByTime(20);
    expect(input.states.at(-1)).toEqual({
      phase: "recording",
      startedAt: start + 2020,
    });
    const reads = meter.analyser.getFloatTimeDomainData.mock.calls.length;
    jest.advanceTimersByTime(2000);
    expect(meter.analyser.getFloatTimeDomainData).toHaveBeenCalledTimes(reads);
    expect(input.states).toHaveLength(3);
    expect(input.dispatch).not.toHaveBeenCalled();
    input.session.stop();
    expect(input.track.stop).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
  await flush();
  expect(input.dispatch.mock.calls[0][1].payload).toEqual({
    audio: "AAECAwQFBgcICQ==",
    mimeType: "audio/webm",
  });
});

test("a late encoder start cannot announce readiness before the first input or forget a brief early signal", async () => {
  const meter = fakeAudio();
  const input = capture({ context: meter.context, deferredStart: true });
  meter.setAmplitude(0.00001);
  jest.useFakeTimers();
  try {
    await input.session.start();
    meter.setAmplitude(0);
    jest.advanceTimersByTime(2000);
    expect(input.states.at(-1)?.phase).toBe("preparing");
    input.recorder().onstart?.();
    expect(input.states.at(-1)?.phase).toBe("recording");
    for (let i = 0; i < 256; i++) input.recorder().chunk(2);
    expect(input.states).toHaveLength(3);
    expect(input.dispatch).not.toHaveBeenCalled();
  } finally {
    input.session.cancel();
    jest.useRealTimers();
  }
});

test("resume starts during the gesture without delaying capture after permission", async () => {
  const permission = deferred<void>();
  const resume = deferred<void>();
  const meter = fakeAudio({ suspend: true, resumeAfter: resume.result });
  const input = capture({
    context: meter.context,
    permission: permission.result,
  });
  const started = input.session.start();
  expect(input.request).toHaveBeenCalledTimes(1);
  expect(meter.resume).toHaveBeenCalledTimes(1);
  expect(meter.connect).not.toHaveBeenCalled();
  permission.resolve();
  await started;
  expect(input.recorder().state).toBe("recording");
  input.recorder().chunk([1, 2]);
  expect(input.states.at(-1)?.phase).toBe("preparing");
  meter.setAmplitude(0.1);
  resume.resolve();
  await flush();
  input.recorder().chunk([3]);
  expect(input.states.at(-1)?.phase).toBe("recording");
  input.session.stop();
  await flush();
  expect(input.dispatch.mock.calls[0][1].payload).toEqual({
    audio: "AQID",
    mimeType: "audio/webm",
  });
});

test("digital silence has a bounded fallback only on a live track delivering encoded data", async () => {
  jest.useFakeTimers();
  try {
    for (const kind of ["quiet", "muted", "stalled", "headerOnly"]) {
      const meter = fakeAudio();
      const input = capture({ context: meter.context });
      input.track.muted = kind === "muted";
      await input.session.start();
      for (let i = 0; i < 20; i++) {
        const empty = kind === "stalled" || (kind === "headerOnly" && i > 0);
        input.recorder().chunk(empty ? 0 : 4);
        jest.advanceTimersByTime(250);
      }
      if (kind === "quiet") {
        expect(input.states.at(-1)?.phase).toBe("recording");
        input.session.cancel();
      } else {
        expect(input.states.at(-1)).toEqual({
          phase: "error",
          error: "interrupted",
        });
      }
      expect(input.dispatch).not.toHaveBeenCalled();
      expect(input.track.stop).toHaveBeenCalledTimes(1);
      expect(meter.close).toHaveBeenCalledTimes(1);
    }
  } finally {
    jest.useRealTimers();
  }
});

test("a quick stop releases delayed permission and flushes even a single short final chunk", async () => {
  const permission = deferred<void>();
  const pending = capture({ permission: permission.result });
  const started = pending.session.start();
  pending.session.stop();
  permission.resolve();
  await started;
  expect(pending.track.stop).toHaveBeenCalledTimes(1);
  expect(pending.dispatch).not.toHaveBeenCalled();
  const input = capture({ finalChunk: [1, 2, 3] });
  await input.session.start();
  input.session.stop();
  input.session.stop();
  await flush();
  expect(input.dispatch).toHaveBeenCalledTimes(1);
  expect(input.dispatch.mock.calls[0][1].payload).toEqual({
    audio: "AQID",
    mimeType: "audio/webm",
  });
  expect(input.track.stop).toHaveBeenCalledTimes(1);
});

test("the waveform samples only the permitted recording stream and releases the graph on stop", async () => {
  const meter = fakeAudio();
  const permission = deferred<void>();
  const input = capture({
    context: meter.context,
    permission: permission.result,
  });
  const started = input.session.start();
  expect(meter.created).toHaveBeenCalledTimes(1);
  expect(meter.connect).not.toHaveBeenCalled();
  expect(input.session.level()).toBe(0);
  permission.resolve();
  await started;
  expect(meter.created).toHaveBeenCalledTimes(1);
  expect(meter.connect).toHaveBeenCalledWith(meter.analyser);
  expect(meter.connect).toHaveBeenCalledTimes(1);
  expect(input.session.level()).toBe(0);
  meter.setAmplitude(0.00001);
  input.recorder().chunk(5);
  const quiet = input.session.level();
  meter.setAmplitude(0.6);
  expect(quiet).toBeGreaterThan(0);
  expect(input.session.level()).toBeGreaterThan(quiet);
  expect(input.dispatch).not.toHaveBeenCalled();
  input.session.stop();
  expect(input.session.level()).toBe(0);
  await flush();
  expect(meter.close).toHaveBeenCalledTimes(1);
  expect(meter.disconnectAnalyser).toHaveBeenCalledTimes(1);
  expect(meter.disconnectSource).toHaveBeenCalledTimes(1);
  expect(input.dispatch).toHaveBeenCalledTimes(1);
});

test("denied and late permissions never attach a source and release the context opened by the gesture", async () => {
  const meter = fakeAudio();
  const denied = capture({ context: meter.context, denied: "NotAllowedError" });
  await denied.session.start();
  const permission = deferred<void>();
  const late = capture({
    context: meter.context,
    permission: permission.result,
  });
  const started = late.session.start();
  late.session.cancel();
  permission.resolve();
  await started;
  expect(meter.connect).not.toHaveBeenCalled();
  expect(meter.close).toHaveBeenCalledTimes(2);
  for (const action of ["cancel", "interrupt", "limit"]) {
    const input = capture({ context: meter.context });
    await input.session.start();
    if (action === "interrupt") input.track.onended?.();
    else if (action === "limit") input.recorder().chunk(610_000);
    else input.session.cancel();
    await flush();
    expect(input.session.level()).toBe(0);
    expect(input.track.stop).toHaveBeenCalledTimes(1);
    expect(input.dispatch).not.toHaveBeenCalled();
    input.session.cancel();
  }
  expect(meter.close).toHaveBeenCalledTimes(5);
  expect(meter.disconnectSource).toHaveBeenCalledTimes(3);
  expect(meter.disconnectAnalyser).toHaveBeenCalledTimes(3);
});

test("an unavailable, suspended or failing visualizer is silent and never prevents explicit transcription", async () => {
  for (const meter of [
    undefined,
    fakeAudio({ suspend: true }),
    fakeAudio({ failConnect: true }),
    fakeAudio({ failRead: true }),
  ]) {
    const input = capture({ context: meter?.context });
    await input.session.start();
    expect(input.session.level()).toBe(0);
    expect(input.states.at(-1)?.phase).toBe("preparing");
    input.recorder().chunk(3);
    expect(input.states.at(-1)?.phase).toBe("preparing");
    input.recorder().chunk(2);
    expect(input.states.at(-1)?.phase).toBe("recording");
    expect(input.dispatch).not.toHaveBeenCalled();
    input.session.stop();
    await flush();
    expect(input.insert).toHaveBeenCalledWith("test transcript");
    if (meter) expect(meter.close).toHaveBeenCalledTimes(1);
  }
});

test("a restricted webview cannot interrupt capture by blocking access to AudioContext", async () => {
  const input = capture({
    get context(): typeof AudioContext {
      throw new DOMException("Blocked", "SecurityError");
    },
  });
  await input.session.start();
  expect(input.states.at(-1)?.phase).toBe("preparing");
  expect(input.session.level()).toBe(0);
  input.recorder().chunk(5);
  expect(input.states.at(-1)?.phase).toBe("preparing");
  input.recorder().chunk(2);
  expect(input.states.at(-1)?.phase).toBe("recording");
  input.session.stop();
  await flush();
  expect(input.dispatch).toHaveBeenCalledTimes(1);
  expect(input.track.stop).toHaveBeenCalledTimes(1);
});

test("explicit stop releases the microphone and transcribes exactly once on the selected node", async () => {
  for (const [mime, mimeType] of [
    ["audio/webm;codecs=opus", "audio/webm"],
    ["audio/mp4", "audio/mp4"],
    ["audio/ogg;codecs=opus", "audio/ogg"],
  ]) {
    const { session, states, insert, request, dispatch, track, recorder } =
      capture({ mime });
    expect(request).not.toHaveBeenCalled();
    await session.start();
    await session.start();
    expect(request).toHaveBeenCalledTimes(1);
    recorder().chunk(2);
    recorder().chunk(2);
    expect(dispatch).not.toHaveBeenCalled();
    session.stop();
    session.stop();
    expect(track.stop).toHaveBeenCalledTimes(1);
    await flush();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith("laptop", {
      plugin: "voice",
      action: "transcribe",
      payload: { audio: "AAAAAA==", mimeType },
    });
    expect(insert).toHaveBeenCalledWith("test transcript");
    expect(states.map((state) => state.phase)).toEqual([
      "requesting",
      "preparing",
      "recording",
      "stopping",
      "transcribing",
      "idle",
    ]);
  }
});

test("local speech never calls Codex and only sends languages supported by the selected model", async () => {
  for (const [model, language, expected] of [
    ["whisper-tiny", "ru", { language: "ru" }],
    ["whisper-large-v3-turbo", "auto", {}],
    ["whisper-tiny", "uk", {}],
    ["tinyasr-en-ru-uk", "auto", {}],
    ["tinyasr-en-ru-uk", "uk", { language: "uk" }],
    ["tinyasr-en-ru-uk", "de", {}],
    ["tinyasr-en-es-it-pt", "es", { language: "es" }],
    ["tinyasr-fr-de", "de", { language: "de" }],
    ["parakeet-tdt-0.6b-v3-int8", "en", {}],
  ] as const) {
    const input = capture({ target: { mode: "local", model, language } });
    await input.session.start();
    input.recorder().chunk(4);
    input.session.stop();
    await flush();
    expect(input.dispatch).toHaveBeenCalledTimes(1);
    expect(input.dispatch).toHaveBeenCalledWith("laptop", {
      plugin: "voice",
      action: "transcribeLocal",
      payload: {
        audio: "AAAAAA==",
        mimeType: "audio/webm",
        model,
        ...expected,
      },
    });
    expect(input.insert).toHaveBeenCalledWith("test transcript");
  }
});

test("a missing or unusable local model preserves the draft without cloud fallback", async () => {
  for (const error of [
    "model_missing",
    "model_invalid",
    "model_load",
    "language_mismatch",
    "busy",
    "timeout",
  ] as const) {
    const input = capture({
      target: { mode: "local", model: "whisper-tiny", language: "auto" },
      response: Promise.resolve({ error }),
    });
    await input.session.start();
    input.recorder().chunk(4);
    input.session.stop();
    await flush();
    expect(input.dispatch).toHaveBeenCalledTimes(1);
    expect(input.dispatch.mock.calls[0][1].action).toBe("transcribeLocal");
    expect(input.insert).not.toHaveBeenCalled();
    expect(input.states.at(-1)).toEqual({ phase: "error", error });
  }
});

test("cancelling while awaiting microphone permission or recording releases late tracks and sends nothing", async () => {
  const permission = deferred<void>();
  const pending = capture({ permission: permission.result });
  const started = pending.session.start();
  pending.session.cancel();
  permission.resolve();
  await started;
  expect(pending.track.stop).toHaveBeenCalledTimes(1);
  expect(pending.dispatch).not.toHaveBeenCalled();
  for (const stopFirst of [true, false]) {
    const input = capture();
    await input.session.start();
    input.recorder().chunk(5);
    if (stopFirst) input.session.stop();
    input.session.cancel();
    await flush();
    expect(input.track.stop).toHaveBeenCalledTimes(1);
    expect(input.dispatch).not.toHaveBeenCalled();
    expect(input.insert).not.toHaveBeenCalled();
    expect(input.states.at(-1)).toEqual({ phase: "idle" });
  }
});

test("a late transcript cannot enter another draft after cancellation", async () => {
  const reply = deferred<Json>();
  const input = capture({ response: reply.result });
  await input.session.start();
  input.recorder().chunk(10);
  input.session.stop();
  await input.submitted;
  expect(input.states.at(-1)?.phase).toBe("transcribing");
  input.session.cancel();
  reply.resolve({ text: "late" });
  await flush();
  expect(input.insert).not.toHaveBeenCalled();
  expect(input.states.at(-1)).toEqual({ phase: "idle" });
  expect(input.dispatch).toHaveBeenCalledTimes(1);
});

test("reaching the size limit requires explicit transcription, oversized or empty audio never reaches IPC", async () => {
  const ready = capture();
  await ready.session.start();
  ready.recorder().chunk(680_000);
  await flush();
  expect(ready.states.at(-1)).toEqual({ phase: "ready" });
  expect(ready.track.stop).toHaveBeenCalledTimes(1);
  expect(ready.dispatch).not.toHaveBeenCalled();
  ready.session.stop();
  await ready.submitted;
  expect(ready.dispatch).toHaveBeenCalledTimes(1);
  for (const size of [0, 680_001]) {
    const bad = capture();
    await bad.session.start();
    bad.recorder().chunk(size);
    bad.session.stop();
    await flush();
    expect(bad.states.at(-1)).toEqual({
      phase: "error",
      error: size ? "size" : "invalid_audio",
    });
    expect(bad.dispatch).not.toHaveBeenCalled();
    expect(bad.track.stop).toHaveBeenCalledTimes(1);
  }
});

test("permission, unsupported devices and interrupted tracks fail without sending", async () => {
  for (const [denied, error] of [
    ["NotAllowedError", "permission"],
    ["NotFoundError", "no_device"],
    ["NotReadableError", "in_use"],
  ] as const) {
    const input = capture({ denied });
    await input.session.start();
    expect(input.states.at(-1)).toEqual({ phase: "error", error });
    expect(input.dispatch).not.toHaveBeenCalled();
  }
  const old = capture({ mime: "audio/unsupported" });
  await old.session.start();
  expect(old.states.at(-1)).toEqual({ phase: "error", error: "unsupported" });
  expect(old.request).not.toHaveBeenCalled();
  for (const stopError of [false, true]) {
    const lost = capture({ stopError });
    await lost.session.start();
    if (stopError) lost.session.stop();
    else lost.track.onended?.();
    expect(lost.states.at(-1)).toEqual({
      phase: "error",
      error: "interrupted",
    });
    expect(lost.track.stop).toHaveBeenCalledTimes(1);
    expect(lost.dispatch).not.toHaveBeenCalled();
  }
});

test("only a valid non-empty transcript can be inserted and both locales cover every server failure", () => {
  expect(transcript({ text: "  " })).toEqual({ error: "invalid_audio" });
  expect(transcript({ text: "ok", error: "auth_required" })).toEqual({
    error: "auth_required",
  });
  expect(transcript({ error: "private backend data" })).toEqual({
    error: "failed",
  });
  expect(transcript(null)).toEqual({ error: "failed" });
  for (const error of [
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
  ] as const) {
    expect(transcript({ error })).toEqual({ error });
    expect(en.errors).toHaveProperty(error);
  }
  expect(Object.keys(en.errors).sort()).toEqual(Object.keys(ru.errors).sort());
  expect(Object.keys(en).sort()).toEqual(Object.keys(ru).sort());
});
