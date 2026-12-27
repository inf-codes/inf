import { notFound } from "next/navigation";
import { source } from "./source";

// Fumadocs already includes the locale prefix only where needed.
// Match the exact public paths used by navigation and search.
export async function getPage(params: PageProps<"/[[...slug]]">["params"]) {
  const { slug = [] } = await params;
  return source.getPageByUrl(`/${slug.join("/")}`) ?? notFound();
}
