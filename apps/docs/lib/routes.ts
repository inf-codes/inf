import { notFound } from "next/navigation";
import { source } from "./source";

// Keep the public Russian URLs unprefixed, including the root.
export async function getPage(params: PageProps<"/[[...slug]]">["params"]) {
  const { slug = [] } = await params;
  return source.getPageByUrl(`/${slug.join("/")}`) ?? notFound();
}
