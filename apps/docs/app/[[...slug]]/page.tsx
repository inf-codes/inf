import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
} from "fumadocs-ui/layouts/docs/page";
import components from "fumadocs-ui/mdx";
import type { Metadata } from "next";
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
  const { data } = await getPage(params);
  const { body: Content, toc } = await data.load();

  return (
    <DocsPage toc={toc} breadcrumb={{ enabled: false }}>
      <DocsTitle>{data.title}</DocsTitle>
      <DocsDescription>{data.description}</DocsDescription>
      <DocsBody>
        <Content components={components} />
      </DocsBody>
    </DocsPage>
  );
}
