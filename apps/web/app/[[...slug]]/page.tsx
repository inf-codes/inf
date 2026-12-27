import { Mascot } from "@inf.codes/ui/components/mascot";
import {
  ArrowRightIcon,
  ArrowTopRightIcon,
  ArrowUpIcon,
  GitHubLogoIcon,
  GlobeIcon,
  PlusIcon,
} from "@radix-ui/react-icons";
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
import { pageInfo, pages, privacyPaths } from "../language";
import { Privacy, privacy } from "../privacy";
import { Showroom } from "../showroom";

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
  const { lang, paths, policy, url } = await pageInfo(params);
  const title = `${policy ? privacy[lang].title : content[lang].title} · inf.codes`;
  const description = policy
    ? privacy[lang].summary
    : content[lang].description;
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
  const { lang, policy, paths } = await pageInfo(params);
  const other = lang === "ru" ? "en" : "ru";
  const home = policy ? languages[lang] : "";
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
          <a className="wide-link" href={`${home}#faq`}>
            {t.questions}
          </a>
          <a href={docs}>
            {t.docs}
            <ArrowTopRightIcon aria-hidden="true" />
          </a>
          <a
            className="language"
            href={paths[other]}
            lang={other}
            hrefLang={other}
            aria-label={`${other.toUpperCase()} · ${t.otherLanguage}`}
            title={t.otherLanguage}
          >
            <GlobeIcon aria-hidden="true" />
            {other.toUpperCase()}
          </a>
        </nav>
      </header>
      <main id="main">
        {policy ? <Privacy lang={lang} /> : <Home lang={lang} />}
      </main>
      <footer className="frame">
        <Brand href={home || "#top"} />
        <a href={docs}>{t.docs}</a>
        <a href={repo}>GitHub</a>
        <a href={privacyPaths[lang]}>{privacy[lang].title}</a>
        <a className="back" aria-label={t.back} href="#top">
          <ArrowUpIcon aria-hidden="true" />
        </a>
      </footer>
    </div>
  );
}

function Home({ lang }: { lang: Language }) {
  const t = content[lang];
  const docs = help + languages[lang];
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
            <a className="action start" href={docs}>
              {t.start}
              <ArrowRightIcon aria-hidden="true" />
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
      <section className="faq frame" id="faq" aria-labelledby="questions">
        <h2 id="questions">{t.questions}</h2>
        <div>
          {t.faq.map((item) => (
            <details key={item.title}>
              <summary>
                {item.title}
                <PlusIcon aria-hidden="true" />
              </summary>
              <p>{item.body}</p>
              <a className="guide" href={item.url}>
                {item.link}
                <ArrowTopRightIcon aria-hidden="true" />
              </a>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
