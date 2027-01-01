import { onPreference, savePreference } from "@inf.codes/ui/lib/preferences";
import { type Catalog, fallbackTags, localeTag } from "./i18n";

const key = "inf.codes.locale";

function systemLocale() {
  return (
    (typeof navigator !== "undefined" && localeTag(navigator.language)) || "en"
  );
}

function preference() {
  try {
    return localeTag(localStorage.getItem(key)) ?? "system";
  } catch {
    return "system";
  }
}

/** One store per runtime. A view replacement publishes its catalog and slots together. */
export class LanguageStore {
  readonly #catalogs = new Map<string, Catalog>();
  readonly #listeners = new Set<() => void>();
  #state = this.#resolve(preference());

  #resolve(language: string) {
    const locale = language === "system" ? systemLocale() : language;
    const available = new Set(["en"]);
    for (const catalog of this.#catalogs.values()) {
      for (const tag of Object.keys(catalog)) available.add(tag);
    }
    // A connected client might not yet have the same set of plugins.
    if (language !== "system") available.add(language);
    return { language, locale, languages: [...available].sort() };
  }

  #publish(language = this.#state.language) {
    this.#state = this.#resolve(language);
    for (const notify of this.#listeners) notify();
  }
  subscribe = (notify: () => void) => {
    this.#listeners.add(notify);
    return () => {
      this.#listeners.delete(notify);
    };
  };
  snapshot = () => this.#state;

  install(id: string, catalog?: Catalog) {
    if (catalog && Object.keys(catalog).length) this.#catalogs.set(id, catalog);
    else if (!this.#catalogs.delete(id)) return;
    this.#publish();
  }

  catalog(id: string) {
    return this.#catalogs.get(id);
  }

  menuLabel(id: string, fallback: string, locale = this.#state.locale) {
    const [owner, item] = id.split("/");
    const catalog = this.#catalogs.get(owner);
    if (catalog) {
      for (const tag of fallbackTags(locale)) {
        const label = catalog[tag]?.["navigation." + item];
        if (label?.trim()) return label;
      }
    }
    return fallback;
  }

  #apply = (value: string) => {
    const language = value === "system" ? value : localeTag(value);
    if (language && language !== this.#state.language) this.#publish(language);
  };

  setLanguage = (value: string) => {
    const language = value === "system" ? value : localeTag(value);
    if (!language) throw Error("Invalid language tag");
    this.#apply(language);
    if (typeof window !== "undefined") savePreference(key, language);
  };

  connect = () => {
    const off = onPreference(key, this.#apply);
    const changed = () => {
      if (this.#state.language === "system") this.#publish();
    };
    window.addEventListener("languagechange", changed);
    this.#apply(preference());
    return () => {
      window.removeEventListener("languagechange", changed);
      off();
    };
  };
}
