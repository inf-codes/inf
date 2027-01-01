import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
} from "fumadocs-ui/layouts/docs/page";
import components from "fumadocs-ui/mdx";
import type { Metadata } from "next";
import { GuideTable } from "@/components/guide-table";
import { StepLabel, StepLinks, TutorialIndex } from "@/components/tutorial";
import { i18n } from "@/lib/i18n";
import { navigation } from "@/lib/navigation";
import { getPage } from "@/lib/routes";
import { alternateUrls, origin } from "@/lib/site";
import { source } from "@/lib/source";

type Props = PageProps<"/[[...slug]]">;

export const dynamicParams = false;

export function generateStaticParams() {
  return source
    .getPages()
    .map(({ url }) => ({ slug: url.split("/").filter(Boolean) }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { data, url } = await getPage(params);
  return {
    metadataBase: new URL(origin),
    title: `${data.title} · inf.codes`,
    description: data.description,
    alternates: { canonical: url, languages: alternateUrls(url) },
  };
}

export default async function Page({ params }: Props) {
  const {
    data,
    slugs,
    locale = i18n.defaultLanguage,
    url,
  } = await getPage(params);
  const { body: Content, toc } = await data.load();
  const home = slugs.length === 0;
  const { current, steps, title, isApp } = navigation(
    source.getPageTree(locale),
    url,
  );
  const en = locale === "en";
  const course = { current, steps, title, home: en ? "/en" : "/", en };
  return (
    <DocsPage
      toc={toc}
      full={data.full || home || slugs[0] === "reference"}
      breadcrumb={{ enabled: current < 0 && slugs.length > 1 }}
      tableOfContent={{ style: "clerk", enabled: !home }}
      tableOfContentPopover={{ enabled: !home }}
      footer={{ enabled: isApp }}
      data-overview={home || undefined}
    >
      {current >= 0 && <StepLabel {...course} />}
      <DocsTitle>{data.title}</DocsTitle>
      <DocsDescription className="mb-3">{data.description}</DocsDescription>
      {home && <TutorialIndex title={title} steps={steps} />}
      <DocsBody>
        <Content components={{ ...components, table: GuideTable }} />
      </DocsBody>
      {current >= 0 && <StepLinks {...course} />}
    </DocsPage>
  );
}
