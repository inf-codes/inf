import type { ReactNode } from "react";
import russian from "../beui/lib/agents.ru.json";
import { LocaleProvider } from "../beui/lib/i18n";

export function ChatLocale({
  locale,
  children,
}: {
  locale: string;
  children: ReactNode;
}) {
  return (
    <LocaleProvider
      locale={locale}
      messages={locale.startsWith("ru") ? russian : undefined}
    >
      {children}
    </LocaleProvider>
  );
}
