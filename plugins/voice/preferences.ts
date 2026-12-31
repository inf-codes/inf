import { useSyncExternalStore } from "react";
import type { Model } from "./models";
import { isObject } from "./rpc";

type Mode = "off" | "codex" | "local";
export type Language = "auto" | "ru" | "en";
interface Preference {
  model?: string;
  language: Language;
}

export function languagesFor(model: string): readonly Language[] {
  return model.startsWith("whisper-") ? ["ru", "en"] : [];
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
      const parsed: unknown = JSON.parse(read(modelKey(node)) ?? "null");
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
    choose(node: string, model: string, language?: Language) {
      const next = { ...preference(node), model };
      if (
        language &&
        (language === "auto" || languagesFor(model).includes(language))
      ) {
        if (model.startsWith("whisper-")) next.language = language;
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

export function selectedModel(
  models: Model[] | null | undefined,
  preference: Preference,
) {
  const ready = models?.filter((m) => m.status === "ready");
  return (
    ready?.find((m) => m.id === preference.model)?.id ??
    ready?.find((m) => m.id === "parakeet-tdt-0.6b-v3-int8")?.id ??
    ready?.[0]?.id
  );
}
