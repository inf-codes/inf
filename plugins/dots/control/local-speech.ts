import { record } from "../protocol";

type Local = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>;
const formats = [
  "audio/webm;codecs=opus",
  "audio/mp4",
  "audio/webm",
  "audio/ogg;codecs=opus",
];

// Reuse only the microphone that is already going into the call. The speaker
// and the Dot's voice never enter the recorder. No cloud transcription, new
// permission prompt, filesystem writes, model downloads or offline retries.
export async function listenLocally(
  stream: MediaStream,
  local: Local,
  signal: AbortSignal,
  ready: (active: boolean) => void,
  complete: (transcript: Promise<string | undefined>) => void,
) {
  if (
    signal.aborted ||
    typeof MediaRecorder === "undefined" ||
    typeof AudioContext === "undefined"
  )
    return;
  const mimeType = formats.find((type) => MediaRecorder.isTypeSupported(type));
  if (!mimeType) return;
  const catalog = await local("voice.models", {});
  if (signal.aborted || !record(catalog) || !Array.isArray(catalog.models))
    return;
  const selected = catalog.models.find(
    (model) =>
      record(model) && model.status === "ready" && typeof model.id === "string",
  );
  if (!selected) return;

  const context = new AudioContext();
  let interval: number | undefined;
  let current: MediaRecorder | undefined;
  let work = Promise.resolve();
  let outstanding = 0;
  let stopped = false;
  function close() {
    if (stopped) return;
    stopped = true;
    window.clearInterval(interval);
    if (current?.state === "recording") current.stop();
    void context.close().catch(() => {});
    signal.removeEventListener("abort", close);
    if (!signal.aborted) ready(false);
  }
  signal.addEventListener("abort", close, { once: true });
  async function transcribe(audio: Blob) {
    if (stopped || !audio.size || audio.size > 680000) return;
    const bytes = new Uint8Array(await audio.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 16384)
      binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
    if (stopped) return;
    const result = await local("voice.transcribeLocal", {
      model: selected.id,
      mimeType: mimeType?.split(";")[0],
      audio: btoa(binary),
    });
    if (stopped || !record(result)) return;
    if (
      result.error === "model_invalid" ||
      result.error === "model_missing" ||
      result.error === "model_load"
    )
      close();
    if (typeof result.text === "string") return result.text.trim();
  }

  try {
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    const samples = new Float32Array(analyser.fftSize);
    source.connect(analyser);
    await context.resume();
    if (stopped) return;
    const mic = stream.getAudioTracks()[0];
    let begin = 0;
    let first = 0;
    let last = 0;
    let audible = 0;
    let tooLong = false;
    // Keep a short pre-roll so a wake word or the start of a title is not
    // clipped. Discard empty windows. Never execute a fragment of a long turn.
    function recordWindow(now: number) {
      const recorder = new MediaRecorder(stream, { mimeType });
      current = recorder;
      begin = now;
      first = last = audible = 0;
      recorder.onerror = close;
      recorder.start();
    }
    function finish(capture: boolean) {
      const recorder = current;
      current = undefined;
      if (recorder?.state !== "recording") return;
      if (capture && outstanding < 3) {
        const recording = new Promise<Blob>((resolve) => {
          const chunks: Blob[] = [];
          recorder.ondataavailable = (event) => chunks.push(event.data);
          recorder.onstop = () => resolve(new Blob(chunks));
        });
        outstanding++;
        const transcript = work
          .then(async () => transcribe(await recording))
          .catch(() => undefined);
        work = transcript.then(() => {
          outstanding--;
        });
        complete(transcript);
      }
      recorder.stop();
    }
    function poll() {
      if (stopped) return;
      if (!mic?.enabled || mic.readyState !== "live") {
        finish(false);
        tooLong = false;
        return;
      }
      const now = performance.now();
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (const sample of samples) energy += sample * sample;
      const voiced = energy / samples.length > 0.0001;
      if (tooLong) {
        if (voiced) last = now;
        if (now - last < 800) return;
        tooLong = false;
      }
      if (!current) recordWindow(now);
      if (voiced) {
        if (!first) first = now;
        last = now;
        audible++;
      }
      if (first && now - last >= 820) {
        finish(audible >= 4 && last - first >= 180);
      } else if (first && now - first > 17000) {
        finish(false);
        tooLong = true;
      } else if (!first && now - begin >= 3200) {
        finish(false);
      }
      if (!current && !tooLong) recordWindow(now);
    }
    poll();
    interval = window.setInterval(() => {
      try {
        poll();
      } catch {
        close();
      }
    }, 50);
    ready(true);
  } catch {
    close();
  }
}
