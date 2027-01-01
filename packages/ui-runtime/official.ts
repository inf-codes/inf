import { readdirSync } from "node:fs";
import { join } from "node:path";
import { buildServer, readPlugin } from "../plugin-sdk/build";
import policy from "./distribution.json";
import { signPayload } from "./publisher";

// The index authenticates server-only code and the complete distribution policy.
// Views retain their own signatures for delivery over a paired connection.
export async function writeOfficial(
  revision: number,
  output: string,
  releases: Map<string, string>,
) {
  if (!Number.isSafeInteger(revision) || revision < 1)
    throw Error("Expected a positive integer revision");
  const root = join(import.meta.dir, "../../plugins");
  const servers = [];
  const minimum: Record<string, string> = {};
  const ids = new Set<string>();
  for (const folder of readdirSync(root).sort()) {
    const dir = join(root, folder);
    if (!(await Bun.file(join(dir, "plugin.json")).exists())) continue;
    const { server, view } = await readPlugin(dir);
    const id: string = (view ?? server).id;
    if (!id.startsWith("inf.") || ids.has(id) || policy.retired.includes(id))
      throw Error(`Invalid official plugin ID ${id}`);
    ids.add(id);
    const input = await Bun.file(join(dir, "plugin.json")).json();
    const core = input.minCoreVersion ?? (!view && input.minAppVersion);
    if (core) minimum[id] = core;
    if (view) {
      if (!releases.has(id))
        throw Error(`Missing view in distribution.json: ${id}`);
    } else {
      servers.push(await buildServer(dir, server));
    }
  }
  if (ids.size !== servers.length + releases.size || ids.size > 128)
    throw Error("Invalid official distribution");
  const body = JSON.stringify({
    required: policy.required,
    ...(Object.keys(minimum).length && { minimum }),
    views: [...releases.values()],
    servers,
  });
  const size = Buffer.byteLength(body);
  if (size > 16 * 1024 * 1024) throw Error("Official distribution too large");
  const sha256 = new Bun.CryptoHasher("sha256").update(body).digest("hex");
  const index = await signPayload(
    JSON.stringify({ format: "inf.codes.plugins.v1", revision, sha256, size }),
  );
  const pointer = join(output, "index.json");
  if (await Bun.file(pointer).exists()) {
    const current = JSON.parse((await Bun.file(pointer).json()).payload);
    if (current.revision >= revision)
      throw Error("Increase the catalog revision");
  }
  await Bun.write(join(output, `${sha256}.json`), body);
  await Bun.write(pointer, index);
  console.log(
    `Signed ${ids.size} official plugins at revision ${revision} in ${output}`,
  );
}
