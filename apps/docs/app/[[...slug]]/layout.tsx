import "../globals.css";
import { i18nProvider } from "fumadocs-ui/i18n";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { RootProvider } from "fumadocs-ui/provider/next";
import { i18n } from "@/lib/i18n";
import { getPage } from "@/lib/routes";
import { source } from "@/lib/source";
import { translations } from "@/lib/translations";

export default async function Layout({
  children,
  params,
}: LayoutProps<"/[[...slug]]">) {
  const { locale: lang = i18n.defaultLanguage } = await getPage(params);
  return (
    <html lang={lang} suppressHydrationWarning>
      <body>
        <RootProvider i18n={i18nProvider(translations, lang)}>
          <DocsLayout
            tree={source.getPageTree(lang)}
            links={[
              {
                text: lang === "en" ? "Visit inf.codes" : "На сайт inf.codes",
                url:
                  lang === "en" ? "https://inf.codes/en" : "https://inf.codes/",
                external: true,
              },
            ]}
            nav={{
              title: (
                <span className="inline-flex items-center gap-2">
                  <span className="inf-mark h-4" aria-hidden="true" />
                  inf.codes
                </span>
              ),
              url: lang === i18n.defaultLanguage ? "/" : `/${lang}`,
            }}
          >
            {children}
          </DocsLayout>
        </RootProvider>
      </body>
    </html>
  );
}
