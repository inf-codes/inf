import { createInstance, type ResourceLanguage } from "i18next";
import { initReactI18next } from "react-i18next";

export type { ResourceLanguage } from "i18next";
export { useTranslation } from "react-i18next";

export const languages = ["ru", "en"] as const;
export type Language = (typeof languages)[number];
export type LanguagePreference = Language | "system";
const key = "inf.codes.language";

export function resolveLanguage(
  preference: LanguagePreference,
  locales: readonly string[],
): Language {
  if (preference !== "system") return preference;
  for (const locale of locales) {
    const language = locale.split(/[-_]/, 1)[0].toLowerCase();
    if (language === "ru" || language === "en") return language;
  }
  return "en";
}

function storedLanguage(): LanguagePreference {
  if (typeof window !== "undefined") {
    try {
      const language = window.localStorage.getItem(key);
      if (language === "ru" || language === "en") return language;
    } catch {
      // Storage can be disabled by the embedding webview.
    }
  }
  return "system";
}

let preference = storedLanguage();
export function getLanguagePreference() {
  return preference;
}

function preferredLanguage() {
  // WKWebView can report English even when the native app runs in Russian.
  const nativeLocale =
    typeof document !== "undefined" &&
    document.documentElement.dataset.systemLocale;
  if (nativeLocale) return resolveLanguage(preference, [nativeLocale]);
  return resolveLanguage(
    preference,
    typeof navigator === "undefined"
      ? []
      : (navigator.languages ?? [navigator.language].filter(Boolean)),
  );
}

export const i18n = createInstance();
void i18n.use(initReactI18next).init({
  lng: preferredLanguage(),
  fallbackLng: "en",
  supportedLngs: [...languages],
  interpolation: { escapeValue: false },
  resources: {},
  initAsync: false,
  react: { useSuspense: false },
});

export function registerTranslations(
  namespace: string,
  dictionaries: Record<Language, ResourceLanguage>,
) {
  for (const language of languages) {
    i18n.addResourceBundle(
      language,
      namespace,
      dictionaries[language],
      true,
      true,
    );
  }
}

export function setLanguage(next: LanguagePreference) {
  preference = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(key, next);
    } catch {
      // Keep the choice in memory in a restricted webview.
    }
  }
  return i18n.changeLanguage(preferredLanguage());
}

if (typeof window !== "undefined") {
  document.documentElement.lang = i18n.language;
  i18n.on("languageChanged", (language) => {
    document.documentElement.lang = language;
  });
  window.addEventListener("languagechange", () => {
    if (preference === "system") void i18n.changeLanguage(preferredLanguage());
  });
}
