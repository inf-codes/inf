import { createFromSource } from "fumadocs-core/search/server";
import { symbolResults } from "@/lib/reference";
import { source } from "@/lib/source";

const index = createFromSource(source);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const symbols = symbolResults(
    params.get("query") ?? "",
    params.get("locale") === "en",
  );
  const response = await index.GET(request);
  if (!symbols.length || !response.ok) return response;
  const results = await response.json();
  return Response.json([...symbols, ...results]);
}
