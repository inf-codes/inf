import "../globals.css";
import { i18nProvider } from "fumadocs-ui/i18n";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { RootProvider } from "fumadocs-ui/provider/next";
import { i18n } from "@/lib/i18n";
import { getPage } from "@/lib/routes";
import { source } from "@/lib/source";
import { translations } from "@/lib/translations";
import { version } from "../../../../package.json";

export default async function Layout({
  children,
  params,
}: LayoutProps<"/[[...slug]]">) {
  const { locale: lang = i18n.defaultLanguage } = await getPage(params);
  const home = lang === "en" ? "/en" : "/";
  return (
    <html lang={lang} suppressHydrationWarning>
      <body>
        <RootProvider
          i18n={i18nProvider(translations, lang)}
          theme={{ disableTransitionOnChange: true }}
        >
          <DocsLayout
            tree={source.getPageTree(lang)}
            sidebar={{ defaultOpenLevel: 0 }}
            githubUrl="https://github.com/inf-codes/inf"
            links={[
              {
                text: lang === "en" ? "Visit inf.codes" : "На сайт inf.codes",
                url: `https://inf.codes${home}`,
                external: true,
              },
            ]}
            nav={{
              url: home,
              title: (
                <span className="brand">
                  <span className="inf-mark" aria-hidden="true" />
                  inf.codes
                  <span className="version">v{version}</span>
                </span>
              ),
            }}
          >
            {children}
          </DocsLayout>
        </RootProvider>
      </body>
    </html>
  );
}
