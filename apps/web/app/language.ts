import { notFound } from "next/navigation";
import type { Language } from "./content";

export async function language(
  params: Promise<{ slug?: string[] }>,
): Promise<Language> {
  const { slug = [] } = await params;
  if (slug.length === 0) return "ru";
  if (slug.length === 1 && slug[0] === "en") return "en";
  notFound();
}
