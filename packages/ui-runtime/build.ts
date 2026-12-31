import { join, resolve } from "node:path";
import { buildServer, readPlugin } from "../plugin-sdk/build";
import policy from "./distribution.json";
import { pluginMedia } from "./plugin-media";
import { pack, publisher } from "./publisher";
import { componentNames, sharedStyles, stylesheet } from "./tailwind";

const base = import.meta.dir;
const [mode, arg, path, extra] = Bun.argv.slice(2);
const sourceDir =
  mode === "--plugin" && arg ? resolve(arg) : path ? resolve(path) : undefined;
const source = sourceDir ? await readPlugin(sourceDir) : undefined;
const requested: string | undefined =
  mode === "--plugin" && arg
    ? source?.view?.id
    : mode === "--pack"
      ? arg
      : undefined;
if (
  mode &&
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
if (requested && !sourceDir && !Object.hasOwn(policy.views, requested))
  throw Error("An additional view requires a source directory");
const out = process.env.INF_VIEW_DIST ?? join(base, "dist");
const scripts: string[] = [];
const styles: string[] = [];
const media = JSON.stringify(await pluginMedia());

// Expo embeds a single HTML document and signed views share host controls.
// Bundle the worker only in the host, without a separate network asset.
async function editorWorker() {
  const { outputs } = await Bun.build({
    entrypoints: [
      Bun.resolveSync(
        "monaco-editor/editor/editor.worker",
        join(base, "../ui"),
      ),
    ],
    target: "browser",
    format: "iife",
    minify: true,
  });
  if (outputs.length !== 1 || !outputs[0].path.endsWith(".js"))
    throw Error("The editor worker must be self-contained");
  return JSON.stringify(await outputs[0].text());
}

async function bundle(
  name: string,
  dir: string,
  source?: string,
  style?: string,
) {
  const entry = join(dir, source ? "view.ts" : "main.tsx");
  const { outputs } = await Bun.build({
    target: "browser",
    format: "iife",
    minify: true,
    loader: { ".ttf": "dataurl" },
    entrypoints: [entry],
    files:
      source && style
        ? {
            [entry]: source,
            [join(dir, style)]: await stylesheet(dir, style, name),
          }
        : {},
    outdir: requested ? undefined : out,
    naming: { entry: `${name}.[ext]`, asset: `${name}-[name]-[hash].[ext]` },
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "globalThis.__INF_PLUGIN_MEDIA__": media,
      ...(!source && {
        // The IIFE must parse even though the default ESM worker URL
        // is never used by our offline MonacoEnvironment.
        "import.meta.url": "document.baseURI",
        __INF_EDITOR_WORKER__: await editorWorker(),
      }),
    },
    plugins: source
      ? [
          {
            name: "shared-ui-modules",
            setup(build) {
              build.onResolve(
                {
                  filter:
                    /^(react|react-dom|react\/jsx-runtime|@inf\.codes\/ui-runtime|@inf\.codes\/ui\/(components|agents)\/[\w/-]+)$/,
                },
                ({ path }) => {
                  if (
                    path.startsWith("@inf.codes/ui/") &&
                    !componentNames.has(path)
                  )
                    throw Error(`Unsupported shared component ${path}`);
                  return { path, namespace: "ui" };
                },
              );
              build.onLoad({ filter: /.*/, namespace: "ui" }, ({ path }) => ({
                contents:
                  path === "react/jsx-runtime"
                    ? `module.exports = window.__INF_UI__.jsxFor(${JSON.stringify(name)})`
                    : `module.exports = window.__INF_UI__.modules[${JSON.stringify(path)}]`,
                loader: "js",
              }));
            },
          },
        ]
      : [],
  });
  if (requested) {
    const js = outputs.find((o) => o.path.endsWith(".js"));
    const css = outputs.find((o) => o.path.endsWith(".css"));
    if (outputs.length !== 2 || !js || !css)
      throw Error("Pack requires self-contained JS and CSS");
    return { js: await js.text(), css: await css.text() };
  }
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
if (!requested) {
  await bundle("host", join(base, "src"));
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
  const { view, style } = manifest.entries;
  if (
    id !== manifest.id ||
    !/^[\w-]+\.[jt]sx?$/.test(view) ||
    !/^[\w-]+\.css$/.test(style)
  ) {
    throw Error(`Invalid view manifest for ${id}`);
  }
  const built = await bundle(
    id,
    dir,
    `
    import "./${style}";
    import view from "./${view}";
    window.__INF_UI__.${requested ? "stage" : "register"}(${JSON.stringify(manifest)}, view);
  `,
    style,
  );
  if (built)
    await pack(
      id,
      { manifest, ...built },
      server ? await buildServer(dir, server) : undefined,
    );
}
if (!requested)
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
