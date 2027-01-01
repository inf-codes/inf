import { readdirSync } from "node:fs";
import { join } from "node:path";
import { buildServer, readPlugin } from "../plugin-sdk/build";
import policy from "./distribution.json";
import { writeFeed } from "./official-feed";

export type Versions = Record<string, string>;

// Set the same version before compiling the JS registration, server and view.
// Source manifests and the app's offline seed remain untouched.
export function setVersion(
  versions: Versions,
  ...manifests: ({ id: string; version: string } | undefined)[]
) {
  for (const manifest of manifests) {
    if (!manifest) continue;
    const floor = versions[manifest.id];
    if (floor && Bun.semver.order(floor, manifest.version) > 0)
      manifest.version = floor;
  }
}

// The index authenticates server-only code and the complete distribution policy.
// Views retain their own signatures for delivery over a paired connection.
export async function writeOfficial(
  revision: number,
  output: string,
  releases: Map<string, string>,
  versions: Versions,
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
      setVersion(versions, server);
      servers.push(await buildServer(dir, server));
    }
  }
  if (ids.size !== servers.length + releases.size || ids.size > 128)
    throw Error("Invalid official distribution");
  await writeFeed(revision, output, {
    required: policy.required,
    ...(Object.keys(minimum).length && { minimum }),
    views: [...releases.values()],
    servers,
  });
}
