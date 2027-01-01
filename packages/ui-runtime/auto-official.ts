import { join, resolve } from "node:path";
import {
  type Catalog,
  pinned,
  published,
  readFeed,
  writeFeed,
} from "./official-feed";
import { signPayload } from "./publisher";

type Feed = Awaited<ReturnType<typeof readFeed>>;
type Package = {
  version: string;
  content: string;
  type: "combined" | "view" | "server";
  minimum?: string;
  backend?: Catalog["servers"][number]["manifest"];
};

function packages(feed: Feed) {
  const values = new Map<string, Package>();
  function add(id: string, entry: Package) {
    if (
      !/^inf\.[a-z][a-z0-9_.-]*$/.test(id) ||
      values.has(id) ||
      !/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(entry.version)
    )
      throw Error(`Invalid official plugin ${id}`);
    values.set(id, { ...entry, minimum: feed.catalog.minimum?.[id] });
  }
  for (const { manifest, payload, backend } of feed.views)
    add(manifest.id, {
      version: manifest.version,
      type: backend ? "combined" : "view",
      content: payload,
      backend,
    });
  for (const server of feed.catalog.servers)
    add(server.manifest.id, {
      version: server.manifest.version,
      type: "server",
      content: JSON.stringify(server),
      backend: server.manifest,
    });
  if (
    values.size > 128 ||
    feed.catalog.required.some(
      (id) => !values.has(id) || values.get(id)?.type === "server",
    )
  )
    throw Error("Invalid official plugin set");
  return values;
}

function patch(version: string) {
  const [major, minor, n] = version.split(".");
  if (+n >= 99999999) throw Error("Increase the plugin minor version");
  return [major, minor, Number(n) + 1].join(".");
}

// Signatures are randomized. Compare exactly what the client authenticates,
// including the server digest, and leave unchanged packages on their versions.
export function plan(previous: Feed, next: Feed) {
  if (next.revision !== previous.revision + 1)
    throw Error("Stale official catalog revision");
  const old = packages(previous);
  const current = packages(next);
  const bumps: Record<string, string> = {};
  const changed: string[] = [];
  for (const [id, before] of old) {
    const after = current.get(id);
    // Core 1.3.2 ships Freehand as a server and the composer owns access UI.
    // Older hosts must keep the paired view and server from their own release.
    const retiredToggle =
      id === "inf.provider-freehand" &&
      before.type === "combined" &&
      before.version.startsWith("0.1.") &&
      after?.type === "server" &&
      Bun.semver.order(after.version, "0.2.0") >= 0 &&
      Bun.semver.order(after.minimum ?? "0.0.0", "1.3.2") >= 0;
    if (!after || (after.type !== before.type && !retiredToggle))
      throw Error(`Missing plugin or incompatible package type: ${id}`);
  }
  for (const [id, after] of current) {
    const before = old.get(id);
    if (
      before &&
      before.content === after.content &&
      before.minimum === after.minimum
    )
      continue;
    const nativeChanged = (["binaries", "queuePolicy"] as const).some(
      (key) =>
        JSON.stringify(before?.backend?.[key]) !==
        JSON.stringify(after.backend?.[key]),
    );
    if (
      nativeChanged &&
      (!after.minimum ||
        Bun.semver.order(after.minimum, before?.minimum ?? "1.3.0") <= 0)
    )
      throw Error(`Raise minCoreVersion for new native bindings in ${id}`);
    const migrations = before?.backend?.migrations;
    if (
      migrations &&
      JSON.stringify(migrations) !==
        JSON.stringify(after.backend?.migrations?.slice(0, migrations.length))
    )
      throw Error(`Preserve existing migrations for ${id}`);
    if (before) {
      const order = Bun.semver.order(after.version, before.version);
      if (order < 0) throw Error(`Version rollback for ${id}`);
      if (order === 0) bumps[id] = patch(before.version);
    }
    changed.push(id);
  }
  const policyChanged =
    JSON.stringify(previous.catalog.required) !==
    JSON.stringify(next.catalog.required);
  return { bumps, changed, publish: policyChanged || changed.length > 0 };
}

async function prepare(dir: string) {
  if (process.env.INF_PLUGIN_PUBLISHER_PEM || process.env.GH_TOKEN)
    throw Error("Do not expose publishing credentials to the plugin build");
  const previous = await readFeed(published);
  const versions = Object.fromEntries(
    Array.from(packages(previous), ([id, p]) => [id, p.version]),
  );
  const home = join(dir, "test-publisher");
  function run(script: string, ...args: string[]) {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        "--no-install",
        "--no-macros",
        join(import.meta.dir, script),
        ...args,
      ],
      {
        env: { ...process.env, INF_VIEW_KEY_DIR: home },
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    if (result.exitCode !== 0) throw Error(`Failed to run ${script}`);
  }
  run("publisher.ts");
  const publicFile = join(home, "publisher.pub");
  const revision = String(previous.revision + 1);
  async function build(name: string) {
    const input = join(dir, "versions.json");
    await Bun.write(input, JSON.stringify(versions));
    const output = join(dir, name);
    run("build.ts", "--candidate", revision, output, input);
    return readFeed(output, publicFile);
  }
  let candidate = await build("first");
  const initial = plan(previous, candidate);
  if (!initial.publish) {
    console.log("Official plugins are up to date");
    return;
  }
  if (Object.keys(initial.bumps).length) {
    Object.assign(versions, initial.bumps);
    candidate = await build("versioned");
  }
  const final = plan(previous, candidate);
  if (
    Object.keys(final.bumps).length ||
    JSON.stringify(initial.changed) !== JSON.stringify(final.changed)
  )
    throw Error("Official plugin build changed during versioning");
  // Only public material crosses the job boundary.
  const upload = join(dir, "candidate");
  await Bun.write(join(upload, "publisher.pub"), Bun.file(publicFile));
  await Bun.write(join(upload, `${candidate.sha256}.json`), candidate.body);
  await Bun.write(join(upload, "index.json"), candidate.index);
  console.log(`Changes for revision ${revision}: ${final.changed.join(", ")}`);
}

export async function promote(previous: Feed, candidate: Feed, output: string) {
  const result = plan(previous, candidate);
  if (!result.publish || Object.keys(result.bumps).length)
    throw Error("Refusing to sign an unchanged or unversioned catalog");
  const prior = new Map(previous.views.map((view) => [view.manifest.id, view]));
  const views = [];
  for (const { manifest, payload, server } of candidate.views) {
    const same = prior.get(manifest.id);
    if (same?.payload === payload) {
      views.push(same.file);
    } else {
      const view = await signPayload(payload);
      views.push(server ? JSON.stringify({ view, server }) : view);
    }
  }
  await writeFeed(candidate.revision, output, { ...candidate.catalog, views });
}

if (import.meta.main) {
  const [mode, directory, output, extra] = Bun.argv.slice(2);
  if (mode === "prepare" && directory && !output)
    await prepare(resolve(directory));
  else if (mode === "sign" && directory && output && !extra) {
    if (!process.env.INF_PLUGIN_PUBLISHER_PEM || process.env.INF_VIEW_KEY_DIR)
      throw Error("Missing official publisher environment secret");
    const previous = await readFeed(published);
    const candidate = await readFeed(
      directory,
      join(directory, "publisher.pub"),
    );
    await promote(previous, candidate, output);
    await readFeed(output, pinned);
  } else throw Error("Pass prepare <scratch> or sign <candidate> <output>");
}
