import { useMemo, useSyncExternalStore } from "react";
import {
  type Catalog,
  type Dictionary,
  textDirection,
  translator,
  useTranslation,
} from "./i18n";
import type * as Host from "./index";
import { LanguageStore } from "./language";

// 1.3.0 can replace signed views but predates the host language context.
// Share only the language store between these independent bundles. Never
// change the host SDK or the modules exposed to other publishers.
const key = Symbol.for("inf.codes.official.language.v1");
function sharedStore() {
  const target = window as Window & { [key]?: LanguageStore };
  const existing = target[key];
  if (existing) return existing;
  const store = new LanguageStore();
  const reflect = () => {
    const { locale } = store.snapshot();
    document.documentElement.lang = locale;
    document.documentElement.dir = textDirection(locale);
  };
  store.subscribe(reflect);
  store.connect();
  reflect();
  target[key] = store;
  return store;
}

export function officialRuntime(host: typeof Host, id: string) {
  if (typeof host.useI18n === "function") return host;
  const store = sharedStore();
  let messages: Catalog = {};
  function useLanguage() {
    const state = useSyncExternalStore(
      store.subscribe,
      store.snapshot,
      store.snapshot,
    );
    return { ...state, setLanguage: store.setLanguage };
  }
  return {
    ...host,
    translator,
    legacyI18n: {
      register(catalog: Catalog) {
        messages = catalog;
        store.install(id, catalog);
      },
    },
    useLanguage,
    useI18n(namespace?: string, defaults?: Dictionary) {
      return useTranslation(
        messages,
        useLanguage().locale,
        namespace,
        defaults,
      );
    },
    useArea(name: string) {
      const area = host.useArea(name);
      const state = useSyncExternalStore(
        store.subscribe,
        store.snapshot,
        store.snapshot,
      );
      const items = useMemo(
        () =>
          area.items.map((item) => {
            const label = store.menuLabel(item.id, item.label, state.locale);
            return label === item.label ? item : { ...item, label };
          }),
        [area.items, state],
      );
      return { ...area, items };
    },
  };
}
