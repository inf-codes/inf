import { download } from "@/lib/starter";

export const dynamic = "force-static";

export function GET() {
  return download("scratchpad");
}
