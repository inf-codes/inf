import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
} from "fumadocs-ui/layouts/docs/page";
import components from "fumadocs-ui/mdx";
import { notFound } from "next/navigation";
import { source } from "@/lib/source";

type Props = { params: Promise<{ slug?: string[] }> };

export function generateStaticParams() {
  return source.generateParams();
}

async function getPage(params: Props["params"]) {
  const { slug } = await params;
  return source.getPage(slug) ?? notFound();
}

export async function generateMetadata({ params }: Props) {
  const { data } = await getPage(params);
  return { title: `${data.title} · inf.codes`, description: data.description };
}

export default async function Page({ params }: Props) {
  const { data } = await getPage(params);
  const { body: Content, toc } = await data.load();

  return (
    <DocsPage toc={toc}>
      <DocsTitle>{data.title}</DocsTitle>
      <DocsDescription>{data.description}</DocsDescription>
      <DocsBody>
        <Content components={components} />
      </DocsBody>
    </DocsPage>
  );
}
