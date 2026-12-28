import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

async function open(page: Page, syntheticStream = false) {
  const html: string = require("../dist-mobile/page.js");
  await page.route("**/*", (route) =>
    route.request().url() === appOrigin
      ? route.fulfill({
          contentType: "text/html",
          body: html
            .replace(channelMarker, "voice")
            .replace(localeMarker, "ru"),
        })
      : route.abort(),
  );
  await page.addInitScript((syntheticStream) => {
    let revision = 0;
    let modelQueries = 0;
    let fail = false;
    let uncertain = false;
    const calls: Json[] = [];
    const models = [
      {
        id: "parakeet-tdt-0.6b-v3-int8",
        name: "Parakeet TDT v3",
        bytes: 739508576,
        licence: "CC-BY-4.0",
      },
      {
        id: "whisper-tiny",
        name: "Whisper Tiny",
        bytes: 45981088,
        licence: "Apache-2.0",
      },
      {
        id: "whisper-large-v3-turbo",
        name: "Whisper Large v3 Turbo",
        bytes: 886381760,
        licence: "MIT",
      },
      {
        id: "tinyasr-en-ru-uk",
        name: "Telegram TinyASR (EN/RU/UK)",
        bytes: 39215792,
        licence: "GPL-3.0",
      },
      {
        id: "tinyasr-en-es-it-pt",
        name: "Telegram TinyASR (EN/ES/IT/PT)",
        bytes: 38016698,
        licence: "GPL-3.0",
      },
      {
        id: "tinyasr-fr-de",
        name: "Telegram TinyASR (FR/DE)",
        bytes: 38089450,
        licence: "GPL-3.0",
      },
    ].map((model) => ({ ...model, received: 0, status: "available" }));
    const machine = (online: boolean) => ({
      online,
      snapshot: {
        revision,
        plugins: {
          chats: [],
          voice: {
            installed: models
              .filter((m) => m.status === "ready")
              .map((m) => m.id),
            downloading:
              models.find((m) => m.status === "downloading")?.id ?? null,
          },
        },
      },
    });
    function publish() {
      revision++;
      window.__infReceive?.({
        type: "view",
        view: {
          local: null,
          nodes: { mac: machine(true), work: machine(false) },
        },
      });
    }
    window.addEventListener("fixture-view", publish);
    window.addEventListener("fixture-installed", () => {
      for (const model of models) {
        if (model.status === "downloading") model.status = "ready";
      }
      publish();
    });
    window.addEventListener("fixture-download-error", () => {
      for (const model of models) {
        if (model.status === "downloading") model.status = "failed";
      }
      publish();
    });
    window.addEventListener("fixture-fail", () => {
      fail = true;
    });
    window.addEventListener("fixture-unknown", () => {
      uncertain = true;
    });
    if (!syntheticStream) {
      Object.defineProperty(navigator, "mediaDevices", {
        value: {
          async getUserMedia() {
            document.body.dataset.mic = "active";
            return {
              getTracks: () => [
                {
                  readyState: "live",
                  enabled: true,
                  muted: false,
                  stop() {
                    document.body.dataset.mic = "stopped";
                  },
                },
              ],
            };
          },
        },
      });
      Object.defineProperty(window, "AudioContext", { value: undefined });
      Object.defineProperty(window, "MediaRecorder", {
        value: class {
          static isTypeSupported() {
            return true;
          }
          state = "inactive";
          mimeType = "audio/webm";
          onstop?: () => void;
          ondataavailable?: (event: { data: Blob }) => void;
          start() {
            this.state = "recording";
            queueMicrotask(() => {
              for (const chunk of ["t", "e"])
                this.ondataavailable?.({
                  data: new Blob([chunk], { type: this.mimeType }),
                });
            });
          }
          stop() {
            this.state = "inactive";
            this.ondataavailable?.({
              data: new Blob(["st"], { type: this.mimeType }),
            });
            queueMicrotask(() => this.onstop?.());
          }
        },
      });
    }
    window.ReactNativeWebView = {
      postMessage(raw) {
        const message: PageMessage = JSON.parse(raw);
        if (message.type === "ready") return publish();
        if (message.type !== "dispatch") return;
        const { target, action, id } = message;
        const reply = (value: Json) =>
          window.__infReceive?.({
            type: "response",
            id,
            result: { Ok: value },
          });
        if (action.plugin !== "voice") {
          if (
            action.plugin === "chats" &&
            ["send", "create"].includes(action.action)
          )
            throw Error("Dictation must only edit the draft");
          return reply(null);
        }
        if (target !== "mac") throw Error("Unexpected voice target");
        if (action.action === "models") {
          document.body.dataset.modelQueries = String(++modelQueries);
          return reply({ models });
        }
        calls.push({ action: action.action, payload: action.payload ?? null });
        document.body.dataset.calls = JSON.stringify(calls);
        if (action.action === "transcribe" && document.body.dataset.hold)
          return window.addEventListener(
            "fixture-reply",
            () => reply({ text: "late" }),
            { once: true },
          );
        if (action.action === "transcribe")
          return reply({ text: "через Codex" });
        if (action.action === "transcribeLocal") {
          if (fail) {
            // The new snapshot can arrive before the error reply.
            models[1].status = "invalid";
            publish();
            return setTimeout(() => reply({ error: "model_invalid" }), 50);
          }
          return reply({ text: "найти проект" });
        }
        const model = models.find(
          (m) => m.id === (action.payload as { model: string }).model,
        );
        if (!model) throw Error("Unknown model");
        if (uncertain) {
          uncertain = false;
          return window.__infReceive?.({
            type: "response",
            id,
            result: { Err: "outcome_unknown" },
          });
        }
        model.status =
          action.action === "installModel" ? "downloading" : "available";
        model.received = model.status === "downloading" ? model.bytes / 2 : 0;
        publish();
        reply(null);
      },
    };
  }, syntheticStream);
  await page.goto(appOrigin);
}

test("the packaged recorder keeps a quiet leading tone from the first frame and immediately after warm-up", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(6000);
    await page.addInitScript(() => {
      localStorage.setItem("inf.codes.voice", "codex");
      Object.defineProperty(navigator, "mediaDevices", {
        value: {
          async getUserMedia() {
            const context = new AudioContext({ sampleRate: 48000 });
            await context.resume();
            const destination = context.createMediaStreamDestination();
            const stream = destination.stream;
            const track = stream.getTracks()[0];
            const stop = track.stop.bind(track);
            track.stop = () => {
              stop();
              void context.close();
              document.body.dataset.mic = track.readyState;
            };
            const play = () => {
              // The quiet 400 Hz marker starts at sample zero, followed by
              // a louder 1 kHz tone and 100 ms of silence.
              const signal = context.createBuffer(1, 28800, 48000);
              const samples = signal.getChannelData(0);
              for (let i = 0; i < 24000; i++) {
                const first = i < 9600;
                samples[i] =
                  (first ? 0.004 : 0.3) *
                  Math.cos((2 * Math.PI * (first ? 400 : 1000) * i) / 48000);
              }
              const source = context.createBufferSource();
              source.buffer = signal;
              source.connect(destination);
              source.onended = () => {
                document.body.dataset.played = "true";
              };
              source.start();
            };
            if (document.body.dataset.delay) {
              // Deliver actual zero-filled buffers before a faint room tone.
              const ambient = context.createConstantSource();
              ambient.offset.value = 0.00001;
              ambient.connect(destination);
              ambient.start(context.currentTime + 2);
              window.addEventListener("fixture-speak", play, { once: true });
            } else play();
            return stream;
          },
        },
      });
    });
    await open(page, true);
    const start = page.getByRole("button", {
      name: "Начать голосовой ввод на mac",
    });
    const stop = page.getByRole("button", {
      name: "Остановить и распознать на mac",
    });
    const timer = page.getByRole("timer");
    for (const delay of [false, true]) {
      await page.evaluate((delay) => {
        const { dataset } = document.body;
        dataset.played = "";
        dataset.mic = "";
        dataset.delay = delay ? "true" : "";
        dataset.begin = String(performance.now());
      }, delay);
      await start.tap();
      if (delay) {
        const panel = page.locator("[data-voice-panel]");
        await panel.getByText("Готовим микрофон…").last().waitFor();
        expect(
          await panel.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        expect(await timer.count()).toBe(0);
      }
      await timer.waitFor();
      if (delay) {
        const elapsed = await page.evaluate(() => {
          window.dispatchEvent(new Event("fixture-speak"));
          return performance.now() - Number(document.body.dataset.begin);
        });
        expect(elapsed).toBeGreaterThan(1900);
        expect(await timer.textContent()).toBe("0:00");
      }
      await page.waitForFunction(() => document.body.dataset.played);
      await stop.tap();
      await page.waitForFunction(
        (count) =>
          JSON.parse(document.body.dataset.calls ?? "[]").length === count,
        delay ? 2 : 1,
      );
      await page.locator("[data-voice-panel]").waitFor({ state: "detached" });
      expect(await page.locator("body").getAttribute("data-mic")).toBe("ended");
      // Check the two distinct frequencies in the actual outgoing payload.
      const tone = await page.evaluate(async () => {
        const calls = JSON.parse(document.body.dataset.calls ?? "[]");
        const bytes = Uint8Array.from(atob(calls.at(-1).payload.audio), (c) =>
          c.charCodeAt(0),
        );
        const context = new OfflineAudioContext(1, 1, 16000);
        const pcm = (
          await context.decodeAudioData(bytes.buffer)
        ).getChannelData(0);
        const onset = pcm.findIndex((n) => Math.abs(n) > 0.001);
        function amplitude(offset: number, hz: number) {
          let real = 0,
            imaginary = 0;
          for (let i = 0; i < 1600; i++) {
            const phase = (2 * Math.PI * hz * i) / 16000;
            const sample = pcm[onset + offset + i];
            real += sample * Math.cos(phase);
            imaginary += sample * Math.sin(phase);
          }
          return Math.hypot(real, imaginary) / 800;
        }
        return {
          onset,
          first: amplitude(480, 400),
          second: amplitude(4480, 1000),
          count: calls.length,
        };
      });
      expect(tone.count).toBe(delay ? 2 : 1);
      expect(tone.onset).toBeGreaterThanOrEqual(delay ? 30000 : 0);
      expect(tone.first).toBeGreaterThan(0.001);
      expect(tone.second).toBeGreaterThan(0.08);
    }
  } finally {
    await browser.close();
  }
}, 20000);

test("quick restarts, hiding the chat and switching drafts cancel the right session", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
      hasTouch: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    await page.addInitScript(() =>
      localStorage.setItem("inf.codes.voice", "codex"),
    );
    await open(page);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const start = button("Начать голосовой ввод на mac");
    const panel = page.locator("[data-voice-panel]");
    const draft = page.locator("[data-chat-composer] textarea");
    const released = async () => {
      await panel.waitFor({ state: "detached" });
      expect(await page.locator("body").getAttribute("data-mic")).toBe(
        "stopped",
      );
    };
    await draft.fill("Задача");
    await start.press("Enter");
    await page.getByRole("timer").waitFor();
    await page.keyboard.press("Escape");
    await released();
    await start.tap();
    await button("Отменить запись").tap();
    await released();
    await start.tap();
    await button("Показать боковую панель").tap();
    await released();
    await page.keyboard.press("Escape");
    await start.tap();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await released();
    await start.tap();
    const visibility = (hidden: boolean) =>
      page.evaluate((hidden) => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value: hidden,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    await visibility(true);
    await released();
    await visibility(false);
    expect(await draft.inputValue()).toBe("Задача");
    expect(await page.locator("body").getAttribute("data-calls")).toBeNull();

    await page.setViewportSize({ width: 1100, height: 760 });
    await page.evaluate(() => {
      document.body.dataset.hold = "true";
      window.__infReceive?.({
        type: "view",
        view: {
          local: null,
          nodes: {
            mac: {
              online: true,
              snapshot: {
                revision: 2,
                plugins: {
                  chats: [
                    {
                      id: "second",
                      title: "Другой чат",
                      updatedAt: 2,
                      messageCount: 0,
                    },
                  ],
                },
              },
            },
          },
        },
      });
    });
    await start.press("Enter");
    await button("Остановить и распознать на mac").press("Enter");
    await button("Отменить вставку текста").waitFor();
    await page.getByText("Другой чат", { exact: true }).click();
    await released();
    expect(await draft.inputValue()).toBe("");
    await draft.fill("Второй");
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-reply")));
    await page.getByRole("heading", { name: "Другой чат" }).waitFor();
    expect(await draft.inputValue()).toBe("Второй");
    await button("Назад").click();
    expect(await draft.inputValue()).toBe("Задача");
  } finally {
    await browser.close();
  }
}, 20000);

test("local dictation configures the chat computer, handles downloads and edits only the draft", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const signal = (event: string) =>
      page.evaluate((name) => window.dispatchEvent(new Event(name)), event);
    const chat = () =>
      page.evaluate(() => {
        location.hash = "/";
      });
    const calls = async () =>
      JSON.parse(
        (await page.locator("body").getAttribute("data-calls")) ?? "[]",
      );
    const select = async (label: string, value: string) => {
      await page.getByRole("combobox", { name: label }).tap();
      await page.getByRole("option", { name: value, exact: true }).tap();
    };
    const mode = async (label: string) => {
      await button("Настройки").tap();
      if (page.viewportSize()?.width === 320)
        await select("Раздел настроек", "Голосовой ввод");
      else await button("Голосовой ввод").click();
      await page.waitForURL("**/#/settings/voice/dictation");
      await page.getByRole("tab", { name: label, exact: true }).tap();
    };
    const draft = page.locator("[data-chat-composer] textarea");
    const waitForDraft = (value: string) =>
      page.waitForFunction(
        (text) =>
          document.querySelector<HTMLTextAreaElement>(
            "[data-chat-composer] textarea",
          )?.value === text,
        value,
      );
    const start = button("Начать голосовой ввод на mac");
    const stop = button("Остановить и распознать на mac");
    const download = button("Скачать Whisper Tiny");
    const chosen = button("Выбрана Whisper Tiny");
    const fits = () =>
      page.getByRole("main").evaluate((el) => el.scrollWidth <= el.clientWidth);

    await open(page);
    await draft.fill("Задача");
    expect(await start.count()).toBe(0);
    await mode("Локально");
    await download.waitFor();
    expect(await fits()).toBe(true);
    await select("Компьютер для установки модели", "work · не в сети");
    await page.getByText("Подключите компьютер для голосового ввода").waitFor();
    await chat();
    await button("Настроить локальную диктовку на mac").tap();
    await page.waitForURL("**/#/settings/voice/dictation");
    await download.waitFor();
    expect(await page.locator("body").getAttribute("data-mic")).toBeNull();
    expect(await calls()).toEqual([]);
    await signal("fixture-unknown");
    await download.press("Enter");
    await button("Обновить список").tap();
    expect(await calls()).toEqual([
      {
        action: "installModel",
        payload: { model: "whisper-tiny" },
      },
    ]);
    await download.press("Enter");
    await page.getByText("50%").waitFor();
    expect(await button("Скачать Parakeet TDT v3").isDisabled()).toBe(true);
    await button("Отменить загрузку Whisper Tiny").tap();
    await download.tap();
    await page.getByRole("progressbar").waitFor();
    await signal("fixture-installed");
    await chosen.waitFor();
    await select("Язык диктовки в Whisper", "Русский");
    await button("Скачать Parakeet TDT v3").tap();
    await page.getByRole("progressbar").waitFor();
    await signal("fixture-installed");
    await button("Выбрать Parakeet TDT v3").tap();
    await button("Выбрать Whisper Tiny").tap();
    expect(await chosen.getAttribute("aria-pressed")).toBe("true");
    expect(await fits()).toBe(true);
    await page.setViewportSize({ width: 1100, height: 820 });
    await button("Удалить Parakeet TDT v3").click();
    await button("Отмена").click();
    expect((await calls()).length).toBe(5);
    await button("Удалить Parakeet TDT v3").click();
    await button("В Корзину").click();
    await button("Скачать Parakeet TDT v3").waitFor();
    await chat();
    await start.click();
    await stop.click();
    await waitForDraft("Задача найти проект");
    expect(await page.locator("body").getAttribute("data-mic")).toBe("stopped");
    expect((await calls()).at(-1)).toEqual({
      action: "transcribeLocal",
      payload: {
        audio: "dGVzdA==",
        mimeType: "audio/webm",
        model: "whisper-tiny",
        language: "ru",
      },
    });
    await signal("fixture-fail");
    await start.click();
    await stop.click();
    await page
      .getByText(/Файл модели повреждён/)
      .first()
      .waitFor();
    expect(await draft.inputValue()).toBe("Задача найти проект");
    await button("Настроить локальную диктовку на mac").waitFor();
    expect((await calls()).map((c: { action: string }) => c.action)).toEqual([
      "installModel",
      "installModel",
      "cancelDownload",
      "installModel",
      "installModel",
      "removeModel",
      "transcribeLocal",
      "transcribeLocal",
    ]);
    await mode("Codex");
    await chat();
    await start.click();
    await stop.click();
    await waitForDraft("Задача найти проект через Codex");
    expect((await calls()).at(-1)).toEqual({
      action: "transcribe",
      payload: { audio: "dGVzdA==", mimeType: "audio/webm" },
    });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);

test("TinyASR packs share a row, preserve Whisper and send the selected pack to the computer", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4500);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const event = (name: string) =>
      page.evaluate((name) => window.dispatchEvent(new Event(name)), name);
    const button = (name: RegExp) => page.getByRole("button", { name });
    const pack = page.getByRole("combobox", {
      name: "Языковой пакет Telegram TinyASR",
    });
    const language = page.getByRole("combobox", {
      name: "Язык диктовки в TinyASR",
    });
    const calls = () =>
      page.evaluate(() => JSON.parse(document.body.dataset.calls ?? "[]"));
    const settings = () =>
      page.evaluate(() => {
        location.hash = "/settings/voice/dictation";
      });
    const installed = async (target: RegExp) => {
      await button(target).tap();
      await page.getByRole("progressbar").waitFor();
      await event("fixture-installed");
    };
    const fits = () =>
      page.getByRole("main").evaluate((el) => el.scrollWidth <= el.clientWidth);
    await open(page);
    await settings();
    await page.getByRole("tab", { name: "Локально" }).tap();
    await pack.waitFor();
    expect(
      await page.getByText("Telegram TinyASR", { exact: true }).count(),
    ).toBe(1);
    expect(await pack.textContent()).toContain(
      "Русский, английский, украинский",
    );
    expect(await calls()).toEqual([]);
    await pack.press("Space");
    const focused = page.locator(":focus");
    await page.getByRole("option", { selected: true }).and(focused).waitFor();
    await page.keyboard.press("End");
    await page
      .getByRole("option", { name: /^Французский/ })
      .and(focused)
      .waitFor();
    await page.keyboard.press("Enter");
    await pack.and(focused).waitFor();
    await button(/^Скачать Telegram TinyASR \(Французский/).press("Enter");
    await page.getByText("50%").waitFor();
    expect(await pack.isDisabled()).toBe(true);
    await button(/^Отменить загрузку Telegram TinyASR/).tap();
    await pack.tap();
    await page.getByRole("option", { name: /^Русский, английский/ }).tap();
    await button(/^Скачать Telegram TinyASR \(Русский/).tap();
    await page.getByRole("progressbar").waitFor();
    await event("fixture-download-error");
    await page.getByText(/Загрузка не удалась/).waitFor();
    await installed(/^Повторить загрузку Telegram TinyASR/);
    await button(/^Выбрана Telegram TinyASR/).waitFor();
    expect(await language.textContent()).toContain("Авто");
    const queries = () =>
      page.locator("body").getAttribute("data-model-queries");
    const before = await queries();
    expect(before).not.toBeNull();
    // Unrelated view revisions must not trigger native model and binary checks.
    await event("fixture-view");
    await event("fixture-view");
    await language.tap();
    expect(await queries()).toBe(before);
    await page.getByRole("option", { name: "Українська" }).tap();
    expect(await fits()).toBe(true);
    await installed(/^Скачать Whisper Tiny$/);
    await button(/^Выбрать Whisper Tiny$/).tap();
    const whisper = page.getByRole("combobox", {
      name: "Язык диктовки в Whisper",
    });
    await whisper.tap();
    await page.getByRole("option", { name: "Русский", exact: true }).tap();
    await button(/^Выбрать Telegram TinyASR/).tap();
    expect(await language.textContent()).toContain("Українська");
    await button(/^Выбрать Whisper Tiny$/).tap();
    expect(await whisper.textContent()).toContain("Русский");
    await button(/^Выбрать Telegram TinyASR/).tap();
    expect(await language.textContent()).toContain("Українська");
    await page.evaluate(() => {
      location.hash = "/";
    });
    await button(/^Начать голосовой ввод на mac$/).tap();
    await button(/^Остановить и распознать на mac$/).tap();
    await page.waitForFunction(() =>
      document.body.dataset.calls?.includes("transcribeLocal"),
    );
    expect(await calls()).toEqual([
      { action: "installModel", payload: { model: "tinyasr-fr-de" } },
      { action: "cancelDownload", payload: { model: "tinyasr-fr-de" } },
      { action: "installModel", payload: { model: "tinyasr-en-ru-uk" } },
      { action: "installModel", payload: { model: "tinyasr-en-ru-uk" } },
      { action: "installModel", payload: { model: "whisper-tiny" } },
      {
        action: "transcribeLocal",
        payload: {
          model: "tinyasr-en-ru-uk",
          language: "uk",
          audio: "dGVzdA==",
          mimeType: "audio/webm",
        },
      },
    ]);
    await settings();
    await button(/^Удалить Telegram TinyASR/).tap();
    await button(/^В Корзину$/).tap();
    await button(/^Выбрана Whisper Tiny$/).waitFor();
    expect(await whisper.textContent()).toContain("Русский");
    expect(await fits()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
