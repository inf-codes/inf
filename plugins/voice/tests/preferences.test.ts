import { expect, test } from "bun:test";
import type { Model } from "../models";
import { createVoiceStore, languageFor } from "../preferences";

test("voice preferences apply mode and per-host model changes without echoing them", () => {
  const saved = new Map<string, string>();
  const browser = Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => {
        saved.set(key, value);
      },
    },
  });
  const voice = createVoiceStore(browser);
  const edited: object[] = [];
  browser.addEventListener("inf.preferences.edited", (event) => {
    edited.push((event as CustomEvent).detail);
  });
  const apply = (key: string, value: string) => {
    saved.set(key, value);
    browser.dispatchEvent(
      new CustomEvent("inf.preferences.applied", { detail: { key, value } }),
    );
  };
  const stop = voice.subscribe(() => {});
  const model = "whisper-tiny";
  const key = "inf.codes.voice.model.desktop";
  voice.set("local");
  voice.choose("desktop", model, "ru");
  expect(edited).toEqual([
    { key: "inf.codes.voice", value: "local" },
    { key, value: saved.get(key) },
  ]);
  apply("inf.codes.voice", "off");
  apply(
    "inf.codes.voice.model.laptop",
    JSON.stringify({ model, language: "en" }),
  );
  expect(voice.get()).toBe("off");
  expect(voice.preference("desktop")).toEqual({ model, language: "ru" });
  apply(key, JSON.stringify({ language: "en" }));
  expect(voice.preference("desktop")).toEqual({ language: "en" });
  apply(key, JSON.stringify({ language: "auto" }));
  expect(voice.preference("desktop")).toEqual({ language: "auto" });
  expect(voice.preference("laptop")).toEqual({ model, language: "en" });
  stop();
  apply(key, JSON.stringify({ model, language: "en" }));
  const unsubscribe = voice.subscribe(() => {});
  expect(voice.preference("desktop")).toEqual({ model, language: "en" });
  expect(edited).toHaveLength(2);
  unsubscribe();
});

test("a model only receives the languages it advertises on this computer", () => {
  const voice = createVoiceStore();
  const model = {
    id: "tinyasr-en-ru-uk",
    languages: ["en", "ru", "uk"],
  } as Model;
  const french = { id: "tinyasr-fr-de", languages: ["fr", "de"] } as Model;
  voice.choose("mac", model.id, "uk");
  expect(languageFor(model, voice.preference("mac"))).toBe("uk");
  expect(languageFor(model, voice.preference("phone"))).toBe("auto");
  voice.choose("mac", french.id);
  expect(languageFor(french, voice.preference("mac"))).toBe("auto");
  voice.choose("mac", french.id, "de");
  expect(languageFor(french, voice.preference("mac"))).toBe("de");
  expect(languageFor(model, voice.preference("mac"))).toBe("auto");
});
