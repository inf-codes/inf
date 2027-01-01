import "../globals.css";
import { i18nProvider } from "fumadocs-ui/i18n";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { RootProvider } from "fumadocs-ui/provider/next";
import Link from "next/link";
import { i18n } from "@/lib/i18n";
import { navigation } from "@/lib/navigation";
import { getPage } from "@/lib/routes";
import { source } from "@/lib/source";
import { translations } from "@/lib/translations";
import { version } from "../../../../package.json";

export default async function Layout({
  children,
  params,
}: LayoutProps<"/[[...slug]]">) {
  const { locale: lang = i18n.defaultLanguage, url } = await getPage(params);
  const { tree, isApp } = navigation(source.getPageTree(lang), url);
  const en = lang === "en";
  const home = en ? "/en" : "/";
  const app = en ? "/en/agents" : "/agents";
  return (
    <html lang={lang} suppressHydrationWarning>
      <body>
        <RootProvider
          i18n={i18nProvider(translations, lang)}
          theme={{ disableTransitionOnChange: true }}
        >
          <DocsLayout
            tree={tree}
            sidebar={{
              defaultOpenLevel: 0,
              banner: (
                <nav
                  aria-label={en ? "Documentation" : "Документация"}
                  className="doc-areas"
                >
                  <Link href={home} aria-current={isApp ? undefined : "true"}>
                    {en ? "Plugin SDK" : "SDK плагинов"}
                  </Link>
                  <Link href={app} aria-current={isApp ? "true" : undefined}>
                    {en ? "App guide" : "Приложение"}
                  </Link>
                </nav>
              ),
              footer: (
                <a className="site-link" href={`https://inf.codes${home}`}>
                  {en ? "Visit inf.codes" : "На сайт inf.codes"}{" "}
                  <span aria-hidden="true">↗</span>
                </a>
              ),
            }}
            githubUrl="https://github.com/inf-codes/inf"
            nav={{
              url: isApp ? app : home,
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
