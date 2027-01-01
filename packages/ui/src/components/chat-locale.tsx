import { type ReactNode, useMemo } from "react";
import russian from "../beui/lib/agents.ru.json";
import { type LocaleMessages, LocaleProvider } from "../beui/lib/i18n";

type Catalog = Readonly<Record<string, Readonly<Record<string, string>>>>;

// The shared UI library supplies these labels already. Expose their keys to
// the workbench translation tool without duplicating them in plugin sources.
export const chatDefaults: Catalog = {
  ru: Object.fromEntries(
    Object.entries(russian).flatMap(([group, values]) =>
      Object.entries(values).map(([key, text]) => [
        `agents.${group}.${key}`,
        text,
      ]),
    ),
  ),
};

export function ChatLocale({
  locale,
  catalog,
  tags,
  children,
}: {
  locale: string;
  catalog?: Catalog;
  tags?: readonly string[];
  children: ReactNode;
}) {
  const messages = useMemo(() => {
    const result: LocaleMessages = Object.create(null);
    for (const tag of tags ?? [locale, locale.split("-")[0]]) {
      for (const source of [catalog?.[tag], chatDefaults[tag]]) {
        if (!source) continue;
        for (const [path, text] of Object.entries(source)) {
          const key = /^agents\.([\w-]+)\.([\w-]+)$/.exec(path);
          if (!key) continue;
          result[key[1]] ??= Object.create(null);
          result[key[1]][key[2]] ??= text;
        }
      }
    }
    return result;
  }, [catalog, locale, tags]);
  return (
    <LocaleProvider locale={locale} messages={messages}>
      {children}
    </LocaleProvider>
  );
}
