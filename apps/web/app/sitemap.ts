import type { MetadataRoute } from "next";
import { host, languages } from "./content";

export default function sitemap(): MetadataRoute.Sitemap {
  const urls = { ru: host + languages.ru, en: host + languages.en };
  return Object.values(urls).map((url) => ({
    url,
    alternates: { languages: urls },
  }));
}
