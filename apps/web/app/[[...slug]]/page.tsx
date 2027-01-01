import {
  ArrowUp,
  ArrowUpRight,
  BookOpenText,
  Download,
  Globe,
  Plus,
} from "@inf.codes/ui/components/icons";
import { Mascot } from "@inf.codes/ui/components/mascot";
import { GitHubLogoIcon } from "@radix-ui/react-icons";
import type { Metadata } from "next";
import Image from "next/image";
import valley from "../assets/valley.webp";
import {
  content,
  help,
  host,
  type Language,
  languages,
  repo,
} from "../content";
import { installers } from "../installers";
import { Plugins, Showroom } from "../interactive";
import { pageInfo, pages, pluginPaths, privacyPaths } from "../language";
import { loadPlugins } from "../plugin-catalog";
import { Privacy, privacy } from "../privacy";

type Props = PageProps<"/[[...slug]]">;
export const dynamicParams = false;
export function generateStaticParams() {
  return pages.flatMap((paths) =>
    Object.values(paths).map((url) => ({
      slug: url.split("/").filter(Boolean),
    })),
  );
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { lang, paths, url } = await pageInfo(params);
  const t = content[lang];
  const [name, description] =
    paths === pluginPaths
      ? [t.plugins, t.pluginDescription]
      : paths === privacyPaths
        ? [privacy[lang].title, privacy[lang].summary]
        : [t.title, t.description];
  const title = `${name} · inf.codes`;
  return {
    metadataBase: new URL(host),
    title,
    description,
    alternates: {
      canonical: url,
      languages: { ...paths, "x-default": paths.ru },
    },
    openGraph: {
      title,
      description,
      siteName: "inf.codes",
      url,
      locale: lang === "ru" ? "ru_RU" : "en_US",
      type: "website",
      images: [valley.src],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [valley.src],
    },
  };
}

function Brand({ href }: { href: string }) {
  return (
    <a className="brand" href={href}>
      <Mascot className="mark" />
      inf.codes
    </a>
  );
}

export default async function Landing({ params }: Props) {
  const { lang, paths } = await pageInfo(params);
  const other = lang === "ru" ? "en" : "ru";
  const home = paths === languages ? "" : languages[lang];
  const t = content[lang];
  const docs = help + languages[lang];
  return (
    <div id="top">
      <a className="skip" href="#main">
        {t.skip}
      </a>
      <header className="header frame">
        <Brand href={home || "#top"} />
        <nav aria-label={t.navigation}>
          <a className="wide-link" href={`${home}#features`}>
            {t.features}
          </a>
          <a
            href={pluginPaths[lang]}
            aria-current={paths === pluginPaths ? "page" : undefined}
          >
            {t.plugins}
          </a>
          <a className="wide-link" href={`${home}#faq`}>
            {t.questions}
          </a>
          <a
            href={docs}
            className="docs-link"
            aria-label={t.docs}
            title={t.docs}
          >
            <BookOpenText size={19} />
            <span>{t.docs}</span>
            <ArrowUpRight size={15} aria-hidden="true" />
          </a>
          <a
            className="language"
            href={paths[other]}
            lang={other}
            hrefLang={other}
            aria-label={`${other.toUpperCase()} · ${t.otherLanguage}`}
            title={t.otherLanguage}
          >
            <Globe aria-hidden="true" />
            {other.toUpperCase()}
          </a>
        </nav>
      </header>
      <main id="main">
        {paths === pluginPaths ? (
          <Plugins lang={lang} plugins={await loadPlugins(lang)} />
        ) : paths === privacyPaths ? (
          <Privacy lang={lang} />
        ) : (
          <Home lang={lang} />
        )}
      </main>
      <footer className="frame">
        <Brand href={home || "#top"} />
        <a href={pluginPaths[lang]}>{t.plugins}</a>
        <a href={docs}>{t.docs}</a>
        <a href={repo}>GitHub</a>
        <a href={privacyPaths[lang]}>{privacy[lang].title}</a>
        <a className="back" aria-label={t.back} href="#top">
          <ArrowUp aria-hidden="true" />
        </a>
      </footer>
    </div>
  );
}

function Home({ lang }: { lang: Language }) {
  const t = content[lang];
  return (
    <>
      <div className="sky">
        <div className="intro frame">
          <h1>
            {t.heading[0]}
            <br />
            {t.heading[1]}
          </h1>
          <p>{t.description}</p>
          <div className="actions">
            <a className="action start" href="#downloads">
              <Download aria-hidden="true" />
              {t.download}
            </a>
            <a className="action source" href={repo}>
              <GitHubLogoIcon aria-hidden="true" />
              GitHub
            </a>
          </div>
        </div>
        <section aria-label={t.preview} className="preview" id="features">
          <Image
            className="panorama"
            alt=""
            src={valley}
            fetchPriority="high"
            loading="eager"
          />
          <Showroom lang={lang} />
        </section>
      </div>
      <section
        className="downloads frame"
        id="downloads"
        aria-labelledby="download-title"
      >
        <div>
          <h2 id="download-title">{t.download}</h2>
          <p>{t.install}</p>
          <a
            className="guide"
            href={`${help}${lang === "en" ? "/en" : ""}/mobile`}
          >
            {t.pair}
            <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </div>
        <div>
          {installers.map(({ id, name, requirements, suffix }) => (
            <a className="installer" key={id} href={`/download/${id}`}>
              <span>
                {name}
                <small>{requirements}</small>
              </span>
              <span className="format">
                {suffix.split(".").at(-1)?.toUpperCase()}
                <Download aria-hidden="true" />
              </span>
            </a>
          ))}
          <a
            className="installer"
            href="https://testflight.apple.com/join/Cdt2XC8z"
          >
            <span>
              iOS<small>{t.iosPending}</small>
            </span>
            <span className="format">
              TestFlight
              <ArrowUpRight size={15} aria-hidden="true" />
            </span>
          </a>
          <a className="guide" href={`${repo}/releases`}>
            {t.releases}
            <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </div>
      </section>
      <section className="faq frame" id="faq" aria-labelledby="questions">
        <h2 id="questions">{t.questions}</h2>
        <div>
          {t.faq.map((item) => (
            <details key={item.title}>
              <summary>
                {item.title}
                <Plus aria-hidden="true" />
              </summary>
              <p>{item.body}</p>
              <a className="guide" href={item.url}>
                {item.link}
                <ArrowUpRight size={15} aria-hidden="true" />
              </a>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
