import { download, type Example, sources } from "@/lib/starter";

export const dynamic = "force-static";
export const dynamicParams = false;

const examples = (Object.keys(sources) as Example[]).filter(
  (key) => key !== "scratchpad",
);

export function generateStaticParams() {
  return examples.map((name) => ({ archive: `${name}.zip` }));
}

export async function GET(
  _request: Request,
  { params }: RouteContext<"/examples/[archive]">,
) {
  const { archive } = await params;
  const example = examples.find((key) => `${key}.zip` === archive);
  if (!example) return new Response(null, { status: 404 });
  return download(example);
}
