// Embedded verbatim in the desktop app. There must be no imports from the
// checkout: Bun runs this compiler, never a build script from the chosen folder.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
} from "node:fs";
import { join, posix, sep } from "node:path";

const limit = 1024 * 1024;

function reader(folder: string) {
  if (!lstatSync(folder).isDirectory()) throw Error("Invalid plugin folder");
  const root = realpathSync(folder);
  const files = new Map<string, string>();
  let total = 0;
  let sources = 0;
  return (name: string, optional = false) => {
    const cached = files.get(name);
    if (cached !== undefined) return cached;
    const parts = name.split("/");
    if (
      parts.length > 12 ||
      parts.some(
        (p) => !/^[\w-]+(?:\.[\w-]+)*$/.test(p) || p === "node_modules",
      )
    )
      throw Error("Expected a file inside the plugin folder");
    let file = root;
    for (const [index, part] of parts.entries()) {
      file = join(file, part);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat && optional) return;
      if (
        !stat ||
        (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())
      )
        throw Error("Missing file, special file or symbolic link");
    }
    const fd = openSync(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = fstatSync(fd);
      const real = realpathSync(file);
      // Catalogs share the same size, link and path checks as the code.
      // Charge metadata too, so many tiny files cannot bypass the byte budget.
      const dictionary = name.startsWith("locales/") && name.endsWith(".json");
      total += stat.size + (dictionary ? 256 : 0);
      if (!dictionary) sources++;
      if (
        !real.startsWith(root + sep) ||
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > (name === "plugin.json" ? 32768 : limit) ||
        sources > 128 ||
        total > 4 * limit
      )
        throw Error("Invalid or oversized plugin source");
      const bytes = Buffer.alloc(stat.size + 1);
      if (readSync(fd, bytes, 0, bytes.length, 0) !== stat.size)
        throw Error("Source changed during build");
      const source = new TextDecoder("utf-8", { fatal: true }).decode(
        bytes.subarray(0, stat.size),
      );
      files.set(name, source);
      return source;
    } finally {
      closeSync(fd);
    }
  };
}

export function translationTag(name: string) {
  try {
    const tag = new Intl.Locale(name).baseName;
    if (
      tag !== "system" &&
      tag.length <= 128 &&
      tag === Intl.getCanonicalLocales(name)[0]
    )
      return tag;
  } catch {
    // Report the offending tag rather than an engine-specific Intl error.
  }
  throw Error(`Invalid translation language: ${name}`);
}

// Also used by the bundled and signed compilers. Keep the desktop compiler
// self-contained and use its confined reader for every dictionary.
export function readLocales(
  folder: string,
  read = reader(folder),
  onPlaceholder?: (tag: string, key: string) => void,
) {
  const dir = join(folder, "locales");
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) throw Error("Expected a locales directory");
  const catalog: Record<string, Record<string, string>> = Object.create(null);
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue;
    const parts = file.slice(0, -5).split(".");
    const name = parts.pop() ?? "";
    const tag = translationTag(name);
    catalog[tag] ??= Object.create(null);
    const messages = catalog[tag];
    function flatten(input: unknown, path: string[], depth: number) {
      if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        depth > 16
      )
        throw Error(`Invalid translations in ${file}`);
      for (const [field, value] of Object.entries(input)) {
        const key = [...path, field].join(".");
        // Keep unfinished keys for the sync tool, but out of the bundle so
        // they don't block a fallback or advertise a blank language.
        if (value === null && field.trim()) {
          onPlaceholder?.(tag, key);
          continue;
        }
        if (!field.trim() || Object.hasOwn(messages, key))
          throw Error(`Empty or duplicate translation in ${file}: ${key}`);
        if (typeof value === "string") messages[key] = value;
        else flatten(value, [...path, field], depth + 1);
      }
    }
    flatten(JSON.parse(read("locales/" + file) ?? ""), parts, 0);
  }
  for (const [tag, messages] of Object.entries(catalog)) {
    if (!Object.keys(messages).length) delete catalog[tag];
  }
  return Object.keys(catalog).length ? catalog : undefined;
}

export function localizedView(
  folder: string,
  read?: ReturnType<typeof reader>,
  legacy = false,
) {
  const data = readLocales(folder, read);
  if (!data) return "view";
  // Treat keys like "__proto__" as plain JSON, including in generated code.
  const api = legacy ? "(ui.i18n ?? legacyI18n)" : "ui.i18n";
  return `(ui) => { ${api}?.register(JSON.parse(${JSON.stringify(JSON.stringify(data))})); return view(ui); }`;
}

type SDK = Record<string, string>;

// Resolve even the entry point ourselves. No node_modules, package.json,
// tsconfig, environment substitution, CSS loaders or executable macros.
export async function packIsolated(folder: string, sdk: SDK) {
  const read = reader(folder);
  const manifest = JSON.parse(read("plugin.json") ?? "");
  const { view, server, style } = manifest.entries ?? {};
  if (
    !/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(manifest.id) ||
    manifest.id.startsWith("inf.") ||
    typeof view !== "string" ||
    !/\.[jt]sx?$/.test(view) ||
    (style !== undefined &&
      (typeof style !== "string" || !style.endsWith(".css"))) ||
    (server !== undefined &&
      (typeof server !== "string" || !/\.[jt]s$/.test(server)))
  )
    throw Error("Expected a community plugin with a UI entry");
  const compile = async (entry: string, ui: boolean) => {
    const build = await Bun.build({
      entrypoints: ["inf-entry"],
      target: "browser",
      format: ui ? "iife" : "esm",
      env: "disable",
      tsconfigRaw: { compilerOptions: { jsx: "react-jsx" } },
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [
        {
          name: "isolated-source",
          setup(builder) {
            builder.onResolve(
              { filter: /.*/ },
              ({ path, importer, kind, namespace }) => {
                if (!importer && path === "inf-entry")
                  return { path: "start", namespace: "inf-entry" };
                if (kind !== "import-statement" && kind !== "require-call")
                  throw Error("Only static module imports are supported");
                if (namespace === "inf-entry")
                  return { path: entry, namespace: "source" };
                if (
                  ui &&
                  [
                    "react",
                    "react/jsx-runtime",
                    "@inf.codes/ui-runtime",
                    "@inf.codes/ui/components/button",
                  ].includes(path)
                )
                  return { path, namespace: "shared" };
                if (
                  !ui &&
                  (path === "@inf.codes/plugin-sdk" ||
                    path === "@inf.codes/plugin-sdk/server")
                )
                  return { path: "server", namespace: "sdk" };
                if (
                  namespace === "sdk" &&
                  path.startsWith("./") &&
                  Object.hasOwn(sdk, path.slice(2))
                )
                  return { path: path.slice(2), namespace: "sdk" };
                if (!/^\.\.?\//.test(path) || namespace !== "source")
                  throw Error("Unsupported plugin import");
                const relative = posix.join(posix.dirname(importer), path);
                for (const ext of [
                  "",
                  ".ts",
                  ".tsx",
                  ".js",
                  ".jsx",
                  "/index.ts",
                  "/index.tsx",
                  "/index.js",
                  "/index.jsx",
                ]) {
                  const file = relative + ext;
                  if (/\.[jt]sx?$/.test(file) && read(file, true) !== undefined)
                    return { path: file, namespace: "source" };
                }
                throw Error("Missing plugin module");
              },
            );
            builder.onLoad({ filter: /.*/, namespace: "inf-entry" }, () => ({
              contents: ui
                ? `import view from "./entry"; globalThis.__infSetup = ${localizedView(folder, read)};`
                : 'export {default} from "./entry";',
              loader: "js",
            }));
            builder.onLoad(
              { filter: /.*/, namespace: "source" },
              ({ path }) => ({
                contents: read(path) ?? "",
                loader: posix.extname(path).slice(1) as
                  | "js"
                  | "ts"
                  | "jsx"
                  | "tsx",
              }),
            );
            builder.onLoad(
              { filter: /.*/, namespace: "shared" },
              ({ path }) => ({
                contents: `module.exports = globalThis.__infModules[${JSON.stringify(path)}]`,
                loader: "js",
              }),
            );
            builder.onLoad({ filter: /.*/, namespace: "sdk" }, ({ path }) => ({
              contents: sdk[path],
              loader: "ts",
            }));
          },
        },
      ],
    });
    if (!build.success || build.outputs.length !== 1)
      throw Error("Expected a self-contained module");
    return build.outputs[0].text();
  };
  if (server) {
    for (const name of ["migrations.ts", "migrations.js"]) {
      const source = read(name, true);
      if (source === undefined) continue;
      const literal =
        /^\s*export\s+const\s+migrations\s*=\s*(\[[\s\S]*\])\s*;?\s*$/.exec(
          source,
        )?.[1];
      if (!literal || manifest.migrations)
        throw Error("Expected one literal migrations array");
      manifest.migrations = Bun.JSON5.parse(literal);
    }
  }
  return JSON.stringify({
    format: "inf.isolated.v1",
    manifest,
    js: await compile(view, true),
    css: style ? read(style) : "",
    server: server ? await compile(server, false) : undefined,
  });
}
