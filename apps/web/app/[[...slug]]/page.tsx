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
import { content, help, host, languages, repo } from "../content";
import { language } from "../language";
import { Showroom } from "../showroom";

type Props = PageProps<"/[[...slug]]">;
export const dynamicParams = false;
export function generateStaticParams() {
  return [{ slug: [] }, { slug: ["en"] }];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const lang = await language(params);
  const title = `${content[lang].title} · inf.codes`;
  const description = content[lang].description;
  const url = languages[lang];
  return {
    metadataBase: new URL(host),
    title,
    description,
    alternates: {
      canonical: url,
      languages: { ...languages, "x-default": languages.ru },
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

function Brand() {
  return (
    <a className="brand" href="#top">
      <Mascot className="mark" />
      inf.codes
    </a>
  );
}

export default async function Landing({ params }: Props) {
  const lang = await language(params);
  const other = lang === "ru" ? "en" : "ru";
  const t = content[lang];
  const docs = help + languages[lang];
  return (
    <div id="top">
      <a className="skip" href="#main">
        {t.skip}
      </a>
      <header className="header frame">
        <Brand />
        <nav aria-label={t.navigation}>
          <a className="wide-link" href="#features">
            {t.features}
          </a>
          <a className="wide-link" href="#faq">
            {t.questions}
          </a>
          <a href={docs}>
            {t.docs}
            <ArrowTopRightIcon aria-hidden="true" />
          </a>
          <a
            className="language"
            href={languages[other]}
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
      </main>
      <footer className="frame">
        <Brand />
        <a href={docs}>{t.docs}</a>
        <a href={repo}>GitHub</a>
        <a className="back" aria-label={t.back} href="#top">
          <ArrowUpIcon aria-hidden="true" />
        </a>
      </footer>
    </div>
  );
}
