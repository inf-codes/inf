import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createArchive } from "@/lib/starter";

export const dynamic = "force-static";

export async function GET() {
  const zip = await createArchive((name) =>
    readFile(join(process.cwd(), "examples", "scratchpad", name)),
  );
  return new Response(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="scratchpad.zip"',
    },
  });
}
