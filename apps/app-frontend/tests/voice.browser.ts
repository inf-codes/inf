import { expect, test } from "bun:test";
import {
  appOrigin,
  channelMarker,
  localeMarker,
  type PageMessage,
} from "@inf.codes/mobile-bridge";
import type { Json } from "@inf.codes/plugin-sdk";
import { chromium, type Page } from "playwright-core";

async function open(page: Page) {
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
  await page.addInitScript(() => {
    let revision = 0;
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
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        async getUserMedia() {
          document.body.dataset.mic = "active";
          return {
            getTracks: () => [
              {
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
        }
        stop() {
          this.state = "inactive";
          this.ondataavailable?.({
            data: new Blob(["test"], { type: this.mimeType }),
          });
          queueMicrotask(() => this.onstop?.());
        }
      },
    });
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
        if (action.action === "models") return reply({ models });
        calls.push({ action: action.action, payload: action.payload ?? null });
        document.body.dataset.calls = JSON.stringify(calls);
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
  });
  await page.goto(appOrigin);
}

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
    await pack.focus();
    await page.keyboard.press("Space");
    await page.getByRole("option").first().waitFor();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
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
    await language.tap();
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
