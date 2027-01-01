import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildServer, readPlugin } from "../plugin-sdk/build";
import { buildView, viewCode } from "./bundle";
import policy from "./distribution.json";
import { setVersion, type Versions, writeOfficial } from "./official";
import { pluginMedia } from "./plugin-media";
import { pack, publisher } from "./publisher";
import { sharedStyles } from "./tailwind";

const base = import.meta.dir;
const [operation, arg, path, extra] = Bun.argv.slice(2);
const candidate = operation === "--candidate";
const official = operation === "--official" || candidate;
const versions: Versions =
  candidate && extra ? await Bun.file(extra).json() : {};
const releases = new Map<string, string>();
const desktop = operation === "--desktop-plugin";
const mode = desktop ? "--plugin" : operation;
const sourceDir =
  mode === "--plugin" && arg
    ? desktop
      ? realpathSync(arg)
      : resolve(arg)
    : path && !official
      ? resolve(path)
      : undefined;
const source = sourceDir ? await readPlugin(sourceDir) : undefined;
const requested: string | undefined =
  mode === "--plugin" && arg
    ? source?.view?.id
    : mode === "--pack"
      ? arg
      : undefined;
if (
  mode &&
  !official &&
  (extra ||
    (mode === "--plugin" && path) ||
    !requested ||
    typeof requested !== "string" ||
    requested.length > 96 ||
    !/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(requested))
)
  throw Error(
    "Pass --plugin <directory with a view> or --pack <view ID> [source directory]",
  );
if (desktop && (!requested || requested.startsWith("inf.")))
  throw Error("Select a local plugin with a non-reserved ID and a view");
if (requested && !sourceDir && !Object.hasOwn(policy.views, requested))
  throw Error("An additional view requires a source directory");
const out = process.env.INF_VIEW_DIST ?? join(base, "dist");
const scripts: string[] = [];
const styles: string[] = [];
const assets = await pluginMedia();
const media = JSON.stringify(assets);

// Expo embeds a single HTML document and signed views share host controls.
// Bundle the worker only in the host, without a separate network asset.
async function workerSource(entry: string) {
  const { outputs } = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    minify: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (outputs.length !== 1 || !outputs[0].path.endsWith(".js"))
    throw Error("Workers must be self-contained");
  return JSON.stringify(await outputs[0].text());
}

function include(name: string, outputs: Bun.BuildArtifact[]) {
  for (const { path } of outputs) {
    if (path.endsWith(".js"))
      scripts.push(`<script defer src="./${name}.js"></script>`);
    if (path.endsWith(".css"))
      styles.push(
        `<link rel="stylesheet" href="./${name}.css" data-view="${name}">`,
      );
  }
}

// Local distribution policy is authoritative. Repository contents or a
// marketplace manifest alone cannot opt a view into the desktop WebView.
if (
  !Object.hasOwn(policy.views, policy.root) ||
  policy.required.some((id) => !Object.hasOwn(policy.views, id))
)
  throw Error("Missing required root");
if (!requested && !official) {
  const { outputs } = await Bun.build({
    target: "browser",
    format: "iife",
    minify: true,
    loader: { ".ttf": "dataurl" },
    entrypoints: [join(base, "src/main.tsx")],
    outdir: out,
    naming: { entry: "host.[ext]", asset: "host-[name]-[hash].[ext]" },
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "globalThis.__INF_PLUGIN_MEDIA__": media,
      __INF_ISOLATED_ICONS__: JSON.stringify(assets.glyphs),
      __INF_DOCUMENT_SOURCE__: JSON.stringify(
        (
          await Bun.file(join(base, "src/isolated/document.js")).text()
        ).replaceAll("\r\n", "\n"),
      ),
      // The IIFE must parse even though the default ESM worker URL
      // is never used by our offline MonacoEnvironment.
      "import.meta.url": "document.baseURI",
      __INF_EDITOR_WORKER__: await workerSource(
        Bun.resolveSync(
          "monaco-editor/editor/editor.worker",
          join(base, "../ui"),
        ),
      ),
      __INF_ISOLATED_WORKER__: await workerSource(
        join(base, "src/isolated/worker.tsx"),
      ),
    },
  });
  include("host", outputs);
  await Bun.write(join(out, "ui.css"), await sharedStyles());
  styles.push('<link rel="stylesheet" href="./ui.css" data-view="ui">');
}
const entries =
  sourceDir && requested ? { [requested]: "external" } : policy.views;
for (const [id, folder] of Object.entries(entries)) {
  if (requested && requested !== id) continue;
  if (!/^[\w.-]+$/.test(id) || !/^[\w-]+$/.test(folder))
    throw Error("Invalid UI policy");
  const dir = sourceDir ?? join(base, "../../plugins", folder);
  const { view: manifest, server } = source ?? (await readPlugin(dir));
  if (!manifest) throw Error(`Missing view for ${id}`);
  if (candidate) setVersion(versions, manifest, server);
  const legacy = Boolean(
    (official || requested) &&
      !desktop &&
      Object.hasOwn(policy.views, id) &&
      manifest.minAppVersion === "1.3.0",
  );
  const stage = Boolean(requested || official);
  const outputs = await buildView(id, dir, manifest, media, {
    desktop,
    legacy,
    stage,
    outdir: stage ? undefined : out,
  });
  if (stage) {
    const built = await viewCode(outputs);
    const release = await pack(
      id,
      { manifest, ...built },
      server ? await buildServer(dir, server) : undefined,
      official ? "official" : desktop ? "desktop" : "catalog",
    );
    if (release) releases.set(id, release);
  } else include(id, outputs);
}
if (official) {
  if (Boolean(extra) !== candidate || !arg || !path)
    throw Error("Pass --official <revision> <output directory>");
  await writeOfficial(Number(arg), resolve(path), releases, versions);
}
if (!requested && !official)
  await Bun.write(
    join(out, "index.html"),
    `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>inf.codes</title>
${styles.join("\n")}
${scripts.join("\n")}
</head>
<body><div id="app" data-root="${policy.root}" data-required="${policy.required.join(",")}" data-publisher="${await publisher()}"></div></body>
</html>
`,
  );
