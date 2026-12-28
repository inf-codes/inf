import { join } from "node:path";
import { $ } from "bun";
import {
  download,
  downloadBundle,
  type Fetcher,
  validateCatalog,
} from "../apps/cli/src/marketplace-registry";
import {
  type CommunityPlugin,
  community,
  communityIndex,
  communityRepo,
  newerVersion,
  screenshotSource,
} from "../packages/app/plugin-sdk/src/community";
import { buildPackage } from "../plugins/plugins/build";
import official from "./marketplace.json";

const indexPath = "plugin-marketplace/community.json";
const reserved = new Set(official.plugins.map((entry) => entry.id));

export function readIndex(text: string) {
  if (Buffer.byteLength(text) > 1024 * 1024)
    throw new Error("Community index exceeds 1 MiB");
  const { plugins } = validateCatalog(JSON.parse(text), communityIndex);
  for (const { id } of plugins) {
    if (reserved.has(id)) throw new Error(`Reserved built-in ID: ${id}`);
  }
  return plugins as CommunityPlugin[];
}

export async function inspect(
  source: string,
  fetcher: Fetcher = fetch,
  expected?: string,
) {
  communityRepo(source);
  const { manifest, sha256, bundle } = await downloadBundle(
    source,
    fetcher,
    expected,
  );
  if (
    manifest.api !== 1 ||
    Object.keys(bundle).some(
      (key) => !["manifest", "app", "server"].includes(key),
    )
  )
    throw new Error("Expected an API 1 plugin bundle");
  const { id, title, version } = manifest;
  const [offer] = readIndex(
    JSON.stringify({
      name: community,
      plugins: [
        {
          id,
          title,
          version,
          source,
          sha256,
          description: "Describe the plugin",
          category: "Tools",
          tags: [],
          screenshots: [],
        },
      ],
    }),
  );
  return offer;
}

// CI compares only changed records. No author code, dependencies or build
// scripts run in the catalog repository. A broken older source cannot block a different submission.
export async function verifyChanges(
  plugins: CommunityPlugin[],
  before: CommunityPlugin[],
  fetcher: Fetcher = fetch,
) {
  const prior = new Map(before.map((offer) => [offer.id, offer]));
  for (const offer of plugins) {
    const old = prior.get(offer.id);
    if (old) {
      if (JSON.stringify(offer) === JSON.stringify(old)) continue;
      if (communityRepo(offer.source) !== communityRepo(old.source))
        throw new Error(
          `The publisher repository cannot change for ${offer.id}`,
        );
      if (
        (old.sha256 !== offer.sha256 || old.version !== offer.version) &&
        !newerVersion(offer.version, old.version)
      )
        throw new Error(
          `A new package requires a higher version for ${offer.id}`,
        );
    }
    const pkg = await inspect(offer.source, fetcher, offer.sha256);
    if (
      pkg.id !== offer.id ||
      pkg.version !== offer.version ||
      pkg.title !== offer.title
    )
      throw new Error(`Package metadata mismatch for ${offer.id}`);
    for (const { path } of offer.screenshots ?? []) {
      const bytes = await download(
        screenshotSource(offer.source, path),
        2 * 1024 * 1024,
        fetcher,
      );
      const { width, height, format } = await new Bun.Image(bytes).metadata();
      if (
        !path.endsWith(`.${format}`) &&
        !(format === "jpeg" && path.endsWith(".jpg"))
      )
        throw new Error(`Screenshot type mismatch for ${path}`);
      if (!(width > 0 && height > 0 && width <= 4096 && height <= 4096))
        throw new Error(`Screenshot dimensions exceed 4096 px for ${path}`);
    }
  }
}

async function baseIndex(base: string) {
  if (!/^[0-9a-f]{40}$/.test(base))
    throw new Error("Expected a full base commit");
  const entry = await $`git ls-tree --name-only ${base} -- ${indexPath}`.text();
  if (!entry.trim()) return [];
  return readIndex(await $`git show ${base}:${indexPath}`.text());
}

if (import.meta.main) {
  const [action, input] = Bun.argv.slice(2);
  if (action === "pack" && input) {
    // No trailing newline at the bundle size limit.
    await Bun.write(Bun.stdout, JSON.stringify(await buildPackage(input)));
  } else if (action === "inspect" && input) {
    console.log(JSON.stringify(await inspect(input), null, 2));
  } else if (action === "check") {
    const plugins = readIndex(
      await Bun.file(join(import.meta.dir, "community.json")).text(),
    );
    await verifyChanges(plugins, input ? await baseIndex(input) : []);
    console.log("Community catalog verified");
  } else {
    throw new Error(
      "Usage: bun plugin-marketplace/submit.ts pack <directory> | inspect <url> | check [base-commit]",
    );
  }
}
