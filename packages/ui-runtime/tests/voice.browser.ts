import { expect, test } from "bun:test";
import { join } from "node:path";
import { start } from "../../../apps/core/tests/harness";
import { desktopHarness } from "./browser";
import { mobileHarness } from "./mobile-harness";

// Exercise Chrome's real recorder and analyser using generated audio.
// The test never opens the host microphone or sends audio to a provider.
function generatedAudio() {
  Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
    value: async () => {
      const context = new AudioContext();
      const signal = context.createOscillator();
      const output = context.createMediaStreamDestination();
      signal.connect(output);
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
          : { error: "model_load" };
      if (method === "voice.transcribe") return late.promise;
      throw Error("Unexpected voice operation");
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const tab = (name: string) => page.getByRole("tab", { name, exact: true });
    const draft = page.getByRole("textbox", { name: "Message", exact: true });
    const record = button("Start voice input on this computer");
    const stop = button("Stop and transcribe on this computer");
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
    await stop.click();
    await draft.waitFor();
    expect(await draft.inputValue()).toBe("Keep me Dictated phrase.");
    expect(requests).toEqual([
      { model: "whisper-tiny", language: "ru", mimeType: "audio/webm" },
    ]);
    await record.click();
    await timer.waitFor();
    await stop.click();
    await page.getByText(/could not load the model/i).waitFor();
    expect(methods).not.toContain("voice.transcribe");
    expect(await draft.inputValue()).toBe("Keep me Dictated phrase.");

    await settings();
    await tab("Codex").click();
    await page.getByText(/send your recording to OpenAI/i).waitFor();
    await close.click();
    await record.click();
    await timer.waitFor();
    await stop.click();
    await button("Discard transcription").waitFor();
    await expect.poll(() => requests.length).toBe(3);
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
    await page.addInitScript(() =>
      localStorage.setItem("inf.codes.voice", "local"),
    );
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
    await button("Stop and transcribe on laptop").tap();
    const draft = page.getByRole("textbox", { name: "Message", exact: true });
    await draft.waitFor();
    expect(await draft.inputValue()).toBe("From the selected laptop");
    expect(requests).toEqual([
      { method: "voice.transcribeLocal", model, mimeType: "audio/webm" },
    ]);
    expect(await page.locator("body").getAttribute("data-mic")).toBe("closed");
    expect((await core.call("state.snapshot")).chats).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core.stop();
  }
}, 30_000);
