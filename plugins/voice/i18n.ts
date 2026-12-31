import en from "./locales/en.json";
import ru from "./locales/ru.json";

const strings: typeof en =
  typeof navigator !== "undefined" && navigator.language?.startsWith("ru")
    ? ru
    : en;
export function t(key: string, values: Record<string, string | number> = {}) {
  let text: unknown = strings;
  for (const part of key.split(/\.(.*)/s, 2)) {
    if (!text || typeof text !== "object" || !Object.hasOwn(text, part))
      return String(values.defaultValue ?? key);
    text = (text as Record<string, unknown>)[part];
  }
  return typeof text === "string"
    ? text.replace(/{{(\w+)}}/g, (_, field) => String(values[field] ?? ""))
    : key;
}
