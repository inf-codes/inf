import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

// Exercise Chrome's real recorder and analyser using generated audio.
// The test never opens the host microphone or sends audio to a provider.
function generatedAudio() {
  // The recorder is live before the first encoded bytes exist. Only tests
  // that need to submit a nonempty payload should wait for this event.
  const start = MediaRecorder.prototype.start;
  MediaRecorder.prototype.start = function (timeslice) {
    document.body.dataset.encoded = "";
    this.addEventListener("dataavailable", ({ data }) => {
      if (this.state === "recording" && data.size)
        document.body.dataset.encoded = "yes";
    });
    start.call(this, timeslice);
  };
  Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
    value: async () => {
      if (document.body.dataset.deny)
        throw new DOMException("Permission denied", "NotAllowedError");
      const context = new AudioContext();
      const signal = context.createOscillator();
      const output = context.createMediaStreamDestination();
      const gain = context.createGain();
      gain.gain.value = document.body.dataset.silence ? 0 : 1;
      signal.connect(gain).connect(output);
      signal.start();
      await context.resume();
      const track = output.stream.getAudioTracks()[0];
      const stop = track.stop.bind(track);
      track.stop = () => {
        stop();
        signal.stop();
        void context.close();
        document.body.dataset.mic = "closed";
      };
      document.body.dataset.mic = "open";
      return output.stream;
    },
  });
}

test("voice input records locally and inserts only a confirmed transcript into its own draft", async () => {
  const { home, browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const core = start();
  const shot = async (label: string) => {
    if (process.env.INF_UI_EVIDENCE)
      await page.screenshot({
        path: join(home, `voice-${label}.png`),
        animations: "disabled",
      });
  };
  try {
    if (process.env.INF_UI_EVIDENCE) console.log("Voice screenshots", home);
    await page.emulateMedia({ colorScheme: "dark" });
    await core.useEchoFixture();
    await core.plugin("inf.projects", "open", {
      scratch: true,
      title: "Notes",
    });
    await page.addInitScript(generatedAudio);
    let download = 0;
    let pending = 0;
    const methods: string[] = [];
    const requests: object[] = [];
    const late = Promise.withResolvers<{ text: string }>();
    await connect(page, async (method, params) => {
      if (!method.startsWith("voice.")) return core.call(method, params);
      methods.push(method);
      if (method === "voice.models") {
        const installing = pending > 0;
        if (installing) pending--;
        return {
          models: [
            {
              id: "whisper-tiny",
              name: "Whisper Tiny",
              licence: "Apache-2.0",
              bytes: 1_000_000,
              received: !download ? 0 : installing ? 500_000 : 1_000_000,
              status: !download
                ? "available"
                : installing
                  ? "downloading"
                  : "ready",
            },
          ],
        };
      }
      if (method === "voice.download") {
        expect(params).toEqual({ model: "whisper-tiny" });
        download++;
        pending = 1;
        return { ok: true };
      }
      const { audio, ...rest } = params as { audio: string };
      expect(atob(audio).length).toBeGreaterThan(0);
      requests.push(rest);
      if (method === "voice.transcribeLocal")
        return requests.length === 1
          ? { text: "  Dictated phrase.  " }
          : { error: requests.length === 2 ? "model_load" : "invalid_audio" };
      if (method === "voice.transcribe") return late.promise;
      throw Error("Unexpected voice operation");
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const tab = (name: string) => page.getByRole("tab", { name, exact: true });
    const draft = page.getByRole("textbox", { name: "Message", exact: true });
    const record = button("Start voice input on this computer");
    const stop = button("Stop and transcribe on this computer");
    const submit = async () => {
      await page.locator('body[data-encoded="yes"]').waitFor();
      await stop.click();
    };
    const timer = page.getByRole("timer", { name: "Recording time" });
    const close = button("Close settings");
    const settings = async () => {
      await button("Settings").click();
      await button("Voice input").click();
    };
    await button("Notes").click();
    await draft.fill("Keep me");
    expect(await record.count()).toBe(0);
    expect(methods).toEqual([]);
    await settings();
    await tab("Local").click();
    await button("Download Whisper Tiny").waitFor();
    await close.click();
    await button("Set up local dictation on this computer").click();
    await button("Download Whisper Tiny").click();
    await page.getByRole("progressbar").waitFor();
    await button("Selected Whisper Tiny").waitFor();
    await page.getByLabel("Whisper dictation language").click();
    await page.getByRole("option", { name: "Русский" }).click();
    await shot("settings");
    await close.click();
    expect(download).toBe(1);
    expect(await page.locator("body").getAttribute("data-mic")).toBeNull();

    await record.click();
    await timer.waitFor();
    expect(await draft.isVisible()).toBe(false);
    if (process.env.INF_UI_EVIDENCE) {
      await timer.filter({ hasText: "0:02" }).waitFor();
      await shot("recording");
    }
    await page.keyboard.press("Escape");
    await draft.waitFor();
    expect(await draft.inputValue()).toBe("Keep me");
    expect(await page.locator("body").getAttribute("data-mic")).toBe("closed");
    expect(requests).toEqual([]);

    await record.click();
    await timer.waitFor();
    await button("Settings").click();
    await close.waitFor();
    expect(await page.locator("body").getAttribute("data-mic")).toBe("closed");
    await close.click();
    expect(requests).toEqual([]);

    await record.click();
    await timer.waitFor();
    await submit();
    await draft.waitFor();
    expect(await draft.inputValue()).toBe("Keep me Dictated phrase.");
    expect(requests).toEqual([
      { model: "whisper-tiny", language: "ru", mimeType: "audio/webm" },
    ]);
    await record.click();
    await timer.waitFor();
    await submit();
    const toast = page.locator('[data-slot="toast"]');
    await toast.filter({ hasText: /could not load the model/i }).waitFor();
    expect(
      await page
        .locator("form")
        .getByText(/could not load the model/i)
        .count(),
    ).toBe(0);
    await toast.locator('button[aria-label="Dismiss notification"]').click();
    await toast.waitFor({ state: "detached" });
    await page.evaluate(() => {
      document.body.dataset.silence = "yes";
    });
    await record.click();
    await timer.waitFor({ timeout: 1500 });
    expect(await page.getByText("Preparing microphone…").count()).toBe(0);
    await submit();
    await toast.filter({ hasText: /No speech detected/i }).waitFor();
    expect(
      await toast.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return (
          !el.closest("form") &&
          x > 0 &&
          y > 0 &&
          y < innerHeight / 2 &&
          el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
        );
      }),
    ).toBe(true);
    await shot("no-speech");
    await page.evaluate(() => {
      document.body.dataset.silence = "";
      document.body.dataset.deny = "yes";
    });
    await record.click();
    await toast.filter({ hasText: /allow microphone access/i }).waitFor();
    await expect.poll(() => toast.count()).toBe(1);
    await page.evaluate(() => {
      document.body.dataset.deny = "";
    });
    expect(methods).not.toContain("voice.transcribe");
    expect(await draft.inputValue()).toBe("Keep me Dictated phrase.");

    await settings();
    await tab("Codex").click();
    await page.getByText(/send your recording to OpenAI/i).waitFor();
    await close.click();
    await record.click();
    await timer.waitFor();
    await submit();
    await button("Discard transcription").waitFor();
    await expect.poll(() => requests.length).toBe(4);
    await button("Discard transcription").click();
    late.resolve({ text: "Must not appear" });
    await draft.waitFor();
    expect(requests.at(-1)).toEqual({ mimeType: "audio/webm" });
    expect(await draft.inputValue()).toBe("Keep me Dictated phrase.");
    expect((await core.call("state.snapshot")).turns).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30_000);

test("the packaged phone UI transcribes on the selected host, without cloud fallback", async () => {
  const { home, browser, connect, errors, page } = await mobileHarness();
  const core = start();
  try {
    await core.useEchoFixture();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(generatedAudio);
    await page.addInitScript(() => {
      localStorage.setItem("inf.codes.voice", "local");
      // An older phone can receive a new signed view from the computer.
      // Simulate the shell before it exported the shared toast manager.
      Object.defineProperty(window, "__INF_UI__", {
        configurable: true,
        set(value: { modules: Record<string, unknown> }) {
          value.modules["@inf.codes/ui/components/toast"] = undefined;
          Object.defineProperty(window, "__INF_UI__", {
            value,
            writable: true,
          });
        },
      });
    });
    const model = "parakeet-tdt-0.6b-v3-int8";
    const requests: object[] = [];
    await connect(async (method, params) => {
      if (method === "network.list")
        return {
          mobile: true,
          configured: true,
          deviceId: "phone",
          peers: [{ deviceId: "laptop", role: "node", online: true }],
        };
      if (method !== "network.call") throw Error(method);
      const rpc = params as {
        peer: string;
        method: string;
        params: { audio?: string };
      };
      if (rpc.peer !== "laptop") throw Error("Wrong host");
      if (rpc.method === "voice.models")
        return {
          models: [
            {
              id: model,
              name: "Parakeet",
              licence: "CC-BY-4.0",
              bytes: 100,
              received: 100,
              status: "ready",
            },
          ],
        };
      if (rpc.method.startsWith("voice.")) {
        const { audio, ...detail } = rpc.params;
        requests.push({ method: rpc.method, ...detail });
        if (!audio) throw Error("Missing audio");
        if (requests.length > 1) return { error: "invalid_audio" };
        return { text: "From the selected laptop" };
      }
      return core.call(rpc.method, rpc.params);
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("Start voice input on laptop").tap();
    await page.getByRole("timer").waitFor();
    if (process.env.INF_UI_EVIDENCE) {
      await page.getByRole("timer").filter({ hasText: "0:02" }).waitFor();
      console.log("Mobile dictation screenshot", home);
      await page.screenshot({
        path: join(home, "voice-phone.png"),
        animations: "disabled",
      });
    }
    await page.locator('body[data-encoded="yes"]').waitFor();
    await button("Stop and transcribe on laptop").tap();
    const draft = page.getByRole("textbox", { name: "Message", exact: true });
    await draft.waitFor();
    expect(await draft.inputValue()).toBe("From the selected laptop");
    expect(requests).toEqual([
      { method: "voice.transcribeLocal", model, mimeType: "audio/webm" },
    ]);
    await button("Start voice input on laptop").tap();
    await page.getByRole("timer").waitFor();
    await page.locator('body[data-encoded="yes"]').waitFor();
    await button("Stop and transcribe on laptop").tap();
    const notice = page
      .locator('[data-slot="toast"]')
      .filter({ hasText: /No speech detected/i });
    await notice.waitFor();
    expect(await notice.evaluate((el) => !el.closest("form"))).toBe(true);
    await button("Dismiss voice input error").tap();
    await notice.waitFor({ state: "detached" });
    expect(await draft.inputValue()).toBe("From the selected laptop");
    expect(await page.locator("body").getAttribute("data-mic")).toBe("closed");
    expect((await core.call("state.snapshot")).chats).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30_000);

test("live dictation starts at pointer down and keeps revisions out of the draft", async () => {
  const { browser, connect, errors } = await desktopHarness();
  const page = browser.pages()[0];
  const core = start();
  const model = "tinyasr-en-ru-uk";
  const late = Promise.withResolvers<{ partial: string }>();
  const sessions = new Set<string>();
  let opens = 0,
    closes = 0,
    finals = 0;
  let frames = 0;
  try {
    await page.addInitScript(generatedAudio);
    await page.addInitScript(() =>
      localStorage.setItem("inf.codes.voice", "local"),
    );
    await connect(page, async (method, input) => {
      if (!method.startsWith("voice.")) return core.call(method, input);
      if (method === "voice.models")
        return {
          models: [
            {
              id: model,
              name: "Telegram TinyASR",
              bytes: 100,
              received: 0,
              licence: "Apache-2.0",
              status: "ready",
              languages: ["en", "ru", "uk"],
              preview: "stream",
            },
            {
              id: "gigaam-v4-e2e-rnnt",
              name: "Sber GigaAM v4",
              bytes: 120,
              received: 0,
              licence: "MIT",
              status: "available",
              languages: [],
              preview: "window",
            },
          ],
        };
      if (method !== "voice.transcribeLocal") throw Error(method);
      const params = input as {
        preview?: string;
        session: string;
        sequence: number;
        pcm: string;
        audio: string;
      };
      if (params.preview === "open") {
        expect(input).toMatchObject({ model, preview: "open", language: "uk" });
        expect(params.session).toMatch(/^[a-f0-9]{32}$/);
        sessions.add(params.session);
        expect(sessions.size).toBe(++opens);
        frames = 0;
        return { ok: true };
      }
      if (params.preview === "close") {
        closes++;
        return { ok: true };
      }
      if (params.preview === "feed") {
        expect(sessions.has(params.session)).toBe(true);
        expect(params.sequence).toBe(frames++);
        const pcm = Buffer.from(params.pcm, "base64");
        expect(pcm.length).toBeGreaterThanOrEqual(10240);
        expect(pcm.length % 2).toBe(0);
        expect(pcm.some((b) => b !== 0)).toBe(true);
        if (opens === 1 && frames > 1) return late.promise;
        return { partial: frames === 1 ? "First draft" : "Revised phrase" };
      }
      expect(params).toMatchObject({
        previewSession: [...sessions].at(-1),
        model,
        language: "uk",
        mimeType: "audio/webm",
      });
      expect(atob(params.audio).length).toBeGreaterThan(100);
      finals++;
      return { text: "Final phrase." };
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const record = button("Start voice input on this computer");
    const draft = page.getByRole("textbox", { name: "Message", exact: true });
    const partial = page.getByRole("status", { name: "Live transcript" });
    await record.waitFor();
    await draft.fill("Existing");
    await button("Settings").click();
    await button("Voice input").click();
    await page.getByText("Live", { exact: true }).waitFor();
    await page.getByText("In phrases", { exact: true }).waitFor();
    await page.getByLabel("Dictation language", { exact: true }).click();
    await page.getByRole("option", { name: "Українська" }).click();
    await button("Close settings").click();
    const mountedDraft = await draft.elementHandle();
    await record.hover();
    await page.mouse.down();
    await page.getByRole("timer").waitFor();
    await partial.filter({ hasText: "First draft" }).waitFor();
    await page.mouse.up();
    await expect.poll(() => frames).toBeGreaterThan(1);
    expect(opens).toBe(1);
    expect(await mountedDraft.inputValue()).toBe("Existing");
    await page.keyboard.press("Escape");
    await draft.waitFor();
    late.resolve({ partial: "Late old draft" });
    await expect.poll(() => closes).toBe(1);
    expect(await draft.inputValue()).toBe("Existing");
    expect(finals).toBe(0);

    await record.press("Enter");
    await partial.filter({ hasText: "Revised phrase" }).waitFor();
    expect(await partial.textContent()).toBe("Revised phrase");
    await button("Stop and transcribe on this computer").click();
    await draft.waitFor();
    expect(await draft.inputValue()).toBe("Existing Final phrase.");
    expect(finals).toBe(1);
    await expect.poll(() => closes).toBe(2);

    await record.hover();
    await page.mouse.down();
    await page.getByRole("timer").waitFor();
    await page.mouse.move(10, 10);
    await page.mouse.up();
    await draft.waitFor();
    await expect.poll(() => closes).toBe(3);
    expect(await draft.inputValue()).toBe("Existing Final phrase.");
    expect(finals).toBe(1);
    expect(await page.locator("body").getAttribute("data-mic")).toBe("closed");
    expect(errors).toEqual([]);
  } finally {
    late.resolve({ partial: "" });
    await browser.close();
    await core.stop();
  }
}, 30_000);
