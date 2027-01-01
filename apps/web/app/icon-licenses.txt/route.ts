import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { phosphorLicense } from "@inf.codes/ui/lib/icon-license";

export const dynamic = "force-static";

export async function GET() {
  const providers = await readFile(
    join(process.cwd(), "../../packages/ui/LICENSE.bb"),
    "utf8",
  );
  return new Response(`Radix Icons (MIT License)
Copyright (c) 2022 WorkOS

${phosphorLicense}

Provider icons from bb-app
${providers}`);
}
