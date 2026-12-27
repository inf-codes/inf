import { notFound } from "next/navigation";
import { languages } from "./content";

export const privacyPaths = { ru: "/privacy", en: "/en/privacy" } as const;
export const pages = [languages, privacyPaths];

export async function pageInfo(params: Promise<{ slug?: string[] }>) {
  const { slug = [] } = await params;
  const url = `/${slug.join("/")}`;
  for (const paths of pages) {
    for (const lang of ["ru", "en"] as const) {
      if (paths[lang] === url)
        return { lang, paths, policy: paths === privacyPaths, url };
    }
  }
  notFound();
}
