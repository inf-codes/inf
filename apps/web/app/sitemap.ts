import type { MetadataRoute } from "next";
import { host } from "./content";
import { pages } from "./language";

export default function sitemap(): MetadataRoute.Sitemap {
  return pages.flatMap((paths) => {
    const urls = { ru: host + paths.ru, en: host + paths.en };
    return Object.values(urls).map((url) => ({
      url,
      alternates: { languages: urls },
    }));
  });
}
