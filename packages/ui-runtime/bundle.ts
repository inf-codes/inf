import { realpathSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { localizedView } from "./isolated-pack";
import { componentNames, stylesheet } from "./tailwind";

// Folder builds should never pull local files outside this plugin into the
// signed UI. Check resolved files, including re-exports, CSS URLs and symlinks.
// Bun workspaces can hoist installed dependencies into a parent node_modules.
function desktopImports(dir: string, entry: string): Bun.BunPlugin {
  const roots = [dir + sep];
  for (
    let parent = dirname(dir);
    parent !== dirname(parent);
    parent = dirname(parent)
  )
    roots.push(join(parent, "node_modules") + sep);
  return {
    name: "desktop-plugin-files",
    setup(build) {
      build.onLoad({ filter: /.*/, namespace: "file" }, ({ path }) => {
        if (path === entry) return; // generated in-memory registration module
        const file = realpathSync(path);
        if (
          !roots.some((root) => file.startsWith(root)) ||
          !statSync(file).isFile()
        )
          throw Error(
            "UI import outside plugin directory or installed dependencies",
          );
      });
    },
  };
}

// All three paths (bundled assets, signed releases and local edits) must use
// the same JSX bridge, style scoping and locale registration.
export async function buildView(
  id: string,
  dir: string,
  manifest: { id: string; entries: { view: string; style: string } },
  media: string,
  {
    desktop = false,
    legacy = false,
    stage = false,
    outdir,
  }: {
    desktop?: boolean;
    legacy?: boolean;
    stage?: boolean;
    outdir?: string;
  } = {},
) {
  const { view, style } = manifest.entries;
  if (
    id !== manifest.id ||
    !/^[\w-]+\.[jt]sx?$/.test(view) ||
    !/^[\w-]+\.css$/.test(style)
  ) {
    throw Error(`Invalid view manifest for ${id}`);
  }
  // The stylesheet is read before Bun's onLoad hook runs.
  if (desktop) {
    for (const name of [view, style]) {
      const file = realpathSync(join(dir, name));
      if (!file.startsWith(dir + sep) || !statSync(file).isFile())
        throw Error("UI entry outside plugin directory");
    }
  }
  const bridge = join(import.meta.dir, "__inf.runtime.ts");
  const entry = join(dir, "__inf.entry.ts");
  const { outputs } = await Bun.build({
    ...(desktop && {
      env: "disable" as const,
      tsconfigRaw: { compilerOptions: {} },
    }),
    target: "browser",
    format: "iife",
    minify: true,
    loader: { ".ttf": "dataurl" },
    entrypoints: [entry],
    files: {
      [entry]: `
    ${legacy ? 'import { legacyI18n } from "@inf.codes/ui-runtime";' : ""}
    import "./${style}";
    import view from "./${view}";
    window.__INF_UI__.${stage ? "stage" : "register"}(${JSON.stringify(manifest)}, ${localizedView(dir, undefined, legacy)});
  `,
      ...(legacy && {
        [bridge]: `
                import { officialRuntime } from "./src/official-language";
                module.exports = officialRuntime(window.__INF_UI__.modules["@inf.codes/ui-runtime"], ${JSON.stringify(id)});
              `,
      }),
      [join(dir, style)]: await stylesheet(dir, style, id),
    },
    outdir,
    naming: { entry: `${id}.[ext]`, asset: `${id}-[name]-[hash].[ext]` },
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "globalThis.__INF_PLUGIN_MEDIA__": media,
    },
    plugins: [
      ...(desktop ? [desktopImports(dir, entry)] : []),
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
              if (legacy && path === "@inf.codes/ui-runtime")
                return { path: bridge };
              return { path, namespace: "ui" };
            },
          );
          build.onLoad({ filter: /.*/, namespace: "ui" }, ({ path }) => ({
            contents:
              path === "react/jsx-runtime"
                ? `module.exports = window.__INF_UI__.jsxFor(${JSON.stringify(id)})`
                : `module.exports = window.__INF_UI__.modules[${JSON.stringify(path)}]`,
            loader: "js",
          }));
        },
      },
    ],
  });
  return outputs;
}

export async function viewCode(outputs: Bun.BuildArtifact[]) {
  const js = outputs.find((o) => o.path.endsWith(".js"));
  const css = outputs.find((o) => o.path.endsWith(".css"));
  if (outputs.length !== 2 || !js || !css)
    throw Error("Pack requires self-contained JS and CSS");
  return { js: await js.text(), css: await css.text() };
}
