import { phosphorLicense } from "@inf.codes/ui/lib/icon-license";

export const dynamic = "force-static";

export function GET() {
  return new Response(`Radix Icons (MIT License)
Copyright (c) 2022 WorkOS

${phosphorLicense}\n`);
}
