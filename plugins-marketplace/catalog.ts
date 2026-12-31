import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { descriptions } from "./descriptions";
import {
  artifact,
  type Index,
  object,
  type Plugin,
  pluginId,
  publisher,
  sourceRecord,
  strings,
  text,
  version,
} from "./model";
import { verifyReview } from "./review";
import { signedViewArtifact } from "./views";

const repository = "https://github.com/inf-codes/inf";
export const folder = import.meta.dir;
export const read = (path: string) => {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
    throw Error(`Invalid or oversized local file: ${path}`);
  return readFileSync(path);
};
export const json = (path: string): unknown =>
  JSON.parse(read(path).toString("utf8"));
export const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value, null, 2) + "\n");

function official(base: string): Plugin[] {
  const directory = join(base, "../plugins");
  if (!lstatSync(directory).isDirectory())
    throw Error("Unsafe plugins directory");
  const plugins: Plugin[] = [];
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    if (!item.isDirectory()) continue;
    const dir = join(directory, item.name);
    const files = readdirSync(dir).sort();
    if (!files.includes("plugin.json")) continue;
    const manifestFile = read(join(dir, "plugin.json"));
    const manifest = object(JSON.parse(manifestFile.toString("utf8")));
    const id = pluginId(manifest.id);
    const entries = object(manifest.entries);
    if (
      !id.startsWith("inf.") ||
      item.name !== id.slice(4) ||
      !!entries.server === !!entries.view
    )
      throw Error(`Invalid official plugin: ${id}`);
    const kind = entries.server ? "server" : "view";
    const source = files.filter(
      (path) =>
        /^[\w-][\w.-]*\.(?:[jt]sx?|css)$/.test(path) &&
        !path.includes(".test."),
    );
    for (const entry of Object.values(entries)) {
      if (!source.includes(text(entry)))
        throw Error(`Missing source for ${id}`);
    }
    const [name, description] = descriptions[id] ?? [
      id,
      `First-party ${kind} plugin for Inf.`,
    ];
    const root = `plugins/${item.name}/`;
    plugins.push({
      id,
      name,
      version: version(manifest.version),
      publisher: "inf",
      description,
      source: "official",
      kind,
      repository,
      commit: null,
      permissions: strings(manifest.permissions),
      artifacts: [
        artifact("manifest", root + "plugin.json", manifestFile),
        ...source.map((path) =>
          artifact("source", root + path, read(join(dir, path))),
        ),
      ],
    });
  }
  return plugins;
}

function records(path: string) {
  if (!lstatSync(path).isDirectory())
    throw Error("Unsafe marketplace directory");
  const files = new Map<string, unknown>();
  for (const name of readdirSync(path).sort()) {
    if (!name.endsWith(".json")) continue;
    const id = pluginId(name.slice(0, -5));
    files.set(id, json(join(path, name)));
  }
  return files;
}

function attachViews(base: string, plugins: Plugin[]) {
  const plan = join(base, "views.json");
  if (!lstatSync(plan, { throwIfNoEntry: false })) return;
  const records = Object.entries(object(json(plan)));
  if (!records.length) return;
  if (records.length > 32) throw Error("At most 32 view releases per index");
  const views = join(base, "views");
  if (!lstatSync(views).isDirectory()) throw Error("Unsafe view directory");
  const key = read(join(base, "view-publisher.pub")).toString("utf8").trim();
  for (const [id, commit] of records) {
    const plugin = plugins.find(
      (p) => p.id === id && p.kind === "view" && p.source === "official",
    );
    if (!plugin) throw Error("Unknown official view");
    const manifest = json(join(base, "..", plugin.artifacts[0].url));
    const envelope = read(join(views, `${plugin.id}.json`));
    plugin.artifacts.push(signedViewArtifact(manifest, envelope, key, commit));
  }
}

/** All inputs are local data. Only signed, reviewed proposals enter the index. */
export function generate(base = folder): Index {
  const { revision } = object(json(join(base, "revision.json")));
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  )
    throw Error("Invalid revision");
  const trust = json(join(base, "reviewers.json"));
  const plugins = official(base);
  attachViews(base, plugins);
  const sources = records(join(base, "sources"));
  const reviews = records(join(base, "reviews"));
  for (const [id, record] of sources) {
    const source = sourceRecord(record);
    if (!id.startsWith(publisher(source) + "."))
      throw Error(`Publisher mismatch for ${id}`);
    if (reviews.has(id))
      plugins.push(verifyReview(id, source, reviews.get(id), trust));
  }
  for (const id of reviews.keys())
    if (!sources.has(id)) throw Error(`Orphan approval: ${id}`);
  if (new Set(plugins.map((p) => p.id)).size !== plugins.length)
    throw Error("Duplicate plugin ID");
  plugins.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { schemaVersion: 1, revision, plugins };
}
