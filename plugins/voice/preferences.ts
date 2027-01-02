import { useSyncExternalStore } from "react";
import type { Model } from "./models";
import { isObject } from "./rpc";

type Mode = "off" | "codex" | "local";
const codes = ["ru", "en", "uk", "es", "it", "pt", "fr", "de"] as const;
export type Language = "auto" | (typeof codes)[number];

export function isLanguage(value: unknown): value is Exclude<Language, "auto"> {
  return codes.some((lang) => lang === value);
}
interface Preference {
  model?: string;
  language: Language;
}

export function languageFor(model: Model, preference: Preference): Language {
  return model.languages.includes(preference.language)
    ? preference.language
    : "auto";
}

const key = "inf.codes.voice";
const empty: Preference = { language: "auto" };
const modelPrefix = `${key}.model.`;
const modelKey = (node: string) => modelPrefix + node;

function parseModel(value: string | null | undefined): Preference | undefined {
  try {
    const parsed: unknown = JSON.parse(value ?? "null");
    if (!isObject(parsed)) return;
    const lang = parsed.language;
    if (parsed.model === undefined) {
      if (lang === "auto") return empty;
      if (isLanguage(lang)) return { language: lang };
      return;
    }
    if (
      typeof parsed.model !== "string" ||
      !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(parsed.model)
    )
      return;
    return {
      model: parsed.model,
      language: isLanguage(lang) ? lang : "auto",
    };
  } catch {
    // A damaged preference never changes the transcription service.
  }
}

export function createVoiceStore(
  browser?: {
    readonly localStorage: Pick<Storage, "getItem" | "setItem">;
  } & Partial<
    Pick<Window, "dispatchEvent" | "addEventListener" | "removeEventListener">
  >,
) {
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
    browser?.dispatchEvent?.(
      new CustomEvent("inf.preferences.edited", {
        detail: { key: name, value },
      }),
    );
    for (const listener of listeners) listener();
  }
  const stored = read(key);
  let selected: Mode =
    stored === "codex" || stored === "local" ? stored : "off";

  function preference(node: string) {
    const cached = preferences.get(node);
    if (cached) return cached;
    const choice = parseModel(read(modelKey(node))) ?? empty;
    preferences.set(node, choice);
    return choice;
  }

  function apply(name: string, value: string) {
    if (name === key) {
      if (value !== "codex" && value !== "local" && value !== "off") return;
      if (selected === value) return;
      selected = value;
    } else if (name.startsWith(modelPrefix)) {
      const node = name.slice(modelPrefix.length);
      if (!node || !preferences.has(node)) return;
      const next = parseModel(value);
      if (!next) return;
      const current = preferences.get(node);
      if (current?.model === next.model && current?.language === next.language)
        return;
      preferences.set(node, next);
    } else return;
    for (const listener of listeners) listener();
  }

  function receive(event: Event) {
    const detail: unknown = (event as CustomEvent).detail;
    if (
      isObject(detail) &&
      typeof detail.key === "string" &&
      typeof detail.value === "string"
    )
      apply(detail.key, detail.value);
  }

  return {
    get: () => selected,
    subscribe(listener: () => void) {
      if (!listeners.size) {
        browser?.addEventListener?.("inf.preferences.applied", receive);
        // A signed view can be inactive while another device saves a change.
        apply(key, read(key) ?? "");
        for (const node of preferences.keys())
          apply(modelKey(node), read(modelKey(node)) ?? "");
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size)
          browser?.removeEventListener?.("inf.preferences.applied", receive);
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
      if (language === "auto" || isLanguage(language)) next.language = language;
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
    ready?.find((m) => m.id === preference.model) ??
    ready?.find((m) => m.id === "parakeet-tdt-0.6b-v3-int8") ??
    ready?.[0]
  );
}
