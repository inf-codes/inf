import messages from "./locales/models.en.json";
export function t(
  key: keyof typeof messages,
  props: Record<string, string> = {},
) {
  return messages[key].replace(
    /\{\{(\w+)\}\}/g,
    (_, name: string) => props[name] ?? "",
  );
}
