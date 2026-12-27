import { isObject, type Json } from "@inf.codes/plugin-sdk";
import { useSyncExternalStore } from "react";

type Mode = "off" | "codex" | "local";
export type Language = "auto" | "ru" | "en";
interface Preference {
  model?: string;
  language: Language;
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
    choose(node: string, model: string, language = preference(node).language) {
      const next = { model, language };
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
