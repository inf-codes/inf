import { isObject, type Json } from "@inf.codes/plugin-sdk";
import { useSyncExternalStore } from "react";

type Mode = "off" | "codex" | "local";
export type Language =
  "auto" | "ru" | "en" | "uk" | "es" | "it" | "pt" | "fr" | "de";
interface Preference {
  model?: string;
  language: Language;
  tinyAsr?: Record<string, Language>;
}

const packs = new Map<string, Language[]>([
  ["tinyasr-en-ru-uk", ["ru", "en", "uk"]],
  ["tinyasr-en-es-it-pt", ["en", "es", "it", "pt"]],
  ["tinyasr-fr-de", ["fr", "de"]],
]);

export function languagesFor(model: string): readonly Language[] {
  return model.startsWith("whisper-") ? ["ru", "en"] : (packs.get(model) ?? []);
}

export function selectedLanguage(model: string, preference: Preference) {
  if (model.startsWith("whisper-")) return preference.language;
  return preference.tinyAsr?.[model] ?? "auto";
}

const key = "inf.codes.voice";
const empty: Preference = { language: "auto" };
const modelKey = (node: string) => `${key}.model.${node}`;

export function createVoiceStore(browser?: {
  readonly localStorage: Pick<Storage, "getItem" | "setItem">;
}) {
  const listeners = new Set<() => void>();
  const preferences = new Map<string, Preference>();
  function read(name: string) {
    try {
      return browser?.localStorage.getItem(name);
    } catch {
      return null;
    }
  }
  function save(name: string, value: string) {
    try {
      browser?.localStorage.setItem(name, value);
    } catch {
      // Private webviews can still keep the choice for the current session.
    }
    for (const listener of listeners) listener();
  }
  const stored = read(key);
  let selected: Mode =
    stored === "codex" || stored === "local" ? stored : "off";

  function preference(node: string) {
    const cached = preferences.get(node);
    if (cached) return cached;
    let choice = empty;
    try {
      const parsed: Json = JSON.parse(read(modelKey(node)) ?? "null");
      if (isObject(parsed) && typeof parsed.model === "string") {
        const lang = parsed.language;
        choice = {
          model: parsed.model,
          language: lang === "ru" || lang === "en" ? lang : "auto",
        };
        if (isObject(parsed.tinyAsr)) {
          for (const [id, languages] of packs) {
            const code = parsed.tinyAsr[id];
            const valid = languages.find((language) => language === code);
            if (valid) {
              choice.tinyAsr ??= {};
              choice.tinyAsr[id] = valid;
            }
          }
        }
      }
    } catch {
      // A damaged preference never changes the transcription service.
    }
    preferences.set(node, choice);
    return choice;
  }

  return {
    get: () => selected,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(value: Mode) {
      if (value === selected) return;
      selected = value;
      save(key, value);
    },
    preference,
    choose(node: string, model: string, language?: Language) {
      const next = { ...preference(node), model };
      if (
        language &&
        (language === "auto" || languagesFor(model).includes(language))
      ) {
        if (model.startsWith("whisper-")) next.language = language;
        if (packs.has(model))
          next.tinyAsr = { ...next.tinyAsr, [model]: language };
      }
      preferences.set(node, next);
      save(modelKey(node), JSON.stringify(next));
    },
  };
}

export const voice = createVoiceStore(
  typeof window !== "undefined" ? window : undefined,
);

export function useVoice() {
  return useSyncExternalStore(voice.subscribe, voice.get, () => "off" as const);
}

export function usePreference(node: string) {
  return useSyncExternalStore(
    voice.subscribe,
    () => voice.preference(node),
    () => empty,
  );
}

export function installedModels(snapshot: Json | undefined) {
  if (!isObject(snapshot) || !Array.isArray(snapshot.installed)) return [];
  return snapshot.installed.filter(
    (id): id is string => typeof id === "string" && !!id,
  );
}

export function selectedModel(ready: string[], preference: Preference) {
  return ready.find((id) => id === preference.model) ?? ready[0];
}
