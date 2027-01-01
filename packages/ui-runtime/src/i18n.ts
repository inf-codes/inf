import { createContext, useContext, useMemo } from "react";

/** Compiled keys belong to a single view, including its navigation items. */
export type Dictionary = Readonly<Record<string, string>>;
export type Catalog = Readonly<Record<string, Dictionary>>;
export type Variables = Readonly<Record<string, string | number>>;
export type Translate = (key: string, values?: Variables) => string;

export function localeTag(value: unknown) {
  if (typeof value !== "string" || value.length > 128 || value === "system")
    return;
  try {
    const tag = new Intl.Locale(value).baseName;
    if (tag !== "system" && tag.length <= 128) return tag;
  } catch {
    // Invalid browser or preference data must not prevent startup.
  }
}

export function fallbackTags(locale: string) {
  return parents(localeTag(locale) ?? "en");
}

// Older WebViews expose textInfo as a property instead of a method.
export function textDirection(locale: string) {
  const info = new Intl.Locale(locale) as Intl.Locale & {
    getTextInfo?: () => { direction: string };
    textInfo?: { direction: string };
  };
  const direction = (info.getTextInfo?.() ?? info.textInfo)?.direction;
  return direction === "rtl" ? "rtl" : "ltr";
}

function parents(name: string) {
  const tags = name.split("-");
  const result = [];
  while (tags.length) {
    result.push(tags.join("-"));
    tags.pop();
  }
  if (!result.includes("en")) result.push("en");
  return result;
}

const noMessages: Catalog = {};
export const I18nContext = createContext<{ locale: string; catalog: Catalog }>({
  locale: "en",
  catalog: noMessages,
});

function entry(messages: Dictionary, key: string) {
  if (Object.hasOwn(messages, key) && typeof messages[key] === "string")
    return messages[key];
}

export function translator(
  catalog: Catalog,
  locale: string,
  namespace?: string,
  defaults?: Dictionary,
): Translate {
  const canonical = localeTag(locale) ?? "en";
  const sources = parents(canonical).flatMap((tag) => {
    const messages = catalog[tag];
    return messages ? [{ tag, messages }] : [];
  });
  const plurals = new Map<string, Intl.PluralRules>();
  let numbers: Intl.NumberFormat | undefined;
  return (key, values) => {
    const path = namespace ? namespace + "." + key : key;
    let message: string | undefined;
    for (const { tag, messages } of sources) {
      if (typeof values?.count === "number") {
        let rules = plurals.get(tag);
        if (!rules) {
          rules = new Intl.PluralRules(tag);
          plurals.set(tag, rules);
        }
        message =
          entry(messages, path + "." + rules.select(values.count)) ??
          entry(messages, path + ".other");
      }
      message ??= entry(messages, path);
      if (message !== undefined) break;
    }
    message ??=
      (defaults && entry(defaults, key)) ?? String(values?.defaultValue ?? key);
    if (!values) return message;
    return message.replace(
      /\{\{(\w+)\}\}|\{(\w+)\}/g,
      (original, double, single) => {
        const field = double ?? single;
        if (!Object.hasOwn(values, field)) return original;
        const value = values[field];
        if (typeof value !== "number") return value;
        numbers ??= new Intl.NumberFormat(canonical);
        return numbers.format(value);
      },
    );
  };
}

// Lists can have hundreds of rows. Share Intl formatters between consumers of
// the same dictionary and namespace. Old plugin releases can be collected.
const translations = new WeakMap<
  Catalog,
  { locale: string; byName: Map<string, Translate> }
>();
function shared(catalog: Catalog, locale: string, namespace = "") {
  let cached = translations.get(catalog);
  if (!cached || cached.locale !== locale) {
    cached = { locale, byName: new Map() };
    translations.set(catalog, cached);
  }
  let t = cached.byName.get(namespace);
  if (!t) {
    t = translator(catalog, locale, namespace);
    cached.byName.set(namespace, t);
  }
  return t;
}

export function useI18n(namespace?: string, defaults?: Dictionary) {
  const { locale, catalog } = useContext(I18nContext);
  return useTranslation(catalog, locale, namespace, defaults);
}

export function useTranslation(
  catalog: Catalog,
  locale: string,
  namespace?: string,
  defaults?: Dictionary,
) {
  return useMemo(
    () => ({
      locale,
      t: defaults
        ? translator(catalog, locale, namespace, defaults)
        : shared(catalog, locale, namespace),
    }),
    [catalog, locale, namespace, defaults],
  );
}
