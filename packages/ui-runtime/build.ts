import { join, resolve } from "node:path";
import policy from "./distribution.json";
import { pack, publisher } from "./publisher";
import { componentNames, sharedStyles, stylesheet } from "./tailwind";

const base = import.meta.dir;
const requested = Bun.argv[2] === "--pack" ? Bun.argv[3] : undefined;
if (Bun.argv[2] && (!requested || !Object.hasOwn(policy.views, requested)))
  throw Error("Pass --pack <trusted view ID>");
const sourceDir = requested && Bun.argv[4] ? resolve(Bun.argv[4]) : undefined;
const out = requested
  ? join(
      sourceDir ??
        join(
          base,
          "../../plugins",
          policy.views[requested as keyof typeof policy.views],
        ),
      "dist",
    )
  : (process.env.INF_VIEW_DIST ?? join(base, "dist"));
const scripts: string[] = [];
const styles: string[] = [];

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
    entrypoints: [entry],
    // Inline trusted gallery assets in the same signed view as their markup.
    // Expo embeds these bundles offline and cannot resolve desktop asset URLs.
    loader: { ".webp": "dataurl" },
    files:
      source && style
        ? {
            [entry]: source,
            [join(dir, style)]: await stylesheet(dir, style, name),
          }
        : {},
    outdir: out,
    naming: { entry: `${name}.[ext]`, asset: `${name}-[name]-[hash].[ext]` },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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
    if (
      outputs.length !== 2 ||
      !outputs.every((o) => o.path.endsWith(".js") || o.path.endsWith(".css"))
    )
      throw Error("Pack requires self-contained JS and CSS");
    return;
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
for (const [id, folder] of Object.entries(policy.views)) {
  if (requested && requested !== id) continue;
  if (!/^[\w.-]+$/.test(id) || !/^[\w-]+$/.test(folder))
    throw Error("Invalid UI policy");
  const dir = sourceDir ?? join(base, "../../plugins", folder);
  const manifest = await Bun.file(join(dir, "plugin.json")).json();
  const { view, style } = manifest.entries;
  if (
    id !== manifest.id ||
    !/^[\w-]+\.[jt]sx?$/.test(view) ||
    !/^[\w-]+\.css$/.test(style)
  ) {
    throw Error(`Invalid view manifest for ${id}`);
  }
  await bundle(
    id,
    dir,
    `
    import "./${style}";
    import view from "./${view}";
    window.__INF_UI__.${requested ? "stage" : "register"}(${JSON.stringify(manifest)}, view);
  `,
    style,
  );
  if (requested)
    await pack(id, {
      manifest,
      js: await Bun.file(join(out, `${id}.js`)).text(),
      css: await Bun.file(join(out, `${id}.css`)).text(),
    });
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
