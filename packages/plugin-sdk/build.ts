/** Build checked-out server plugins without importing their entry points into Bun. */
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { Migration } from "./src/server";

const packages = resolve(import.meta.dir, "../../plugins");
const sdk = join(import.meta.dir, "src/server.ts");

function localFile(directory: string, name: string) {
  const file = realpathSync(resolve(directory, name));
  if (!file.startsWith(directory + sep)) {
    throw new Error(`File outside plugin directory: ${name}`);
  }
  return file;
}

function sources(directory: string): Bun.BunPlugin {
  return {
    name: "inf-plugin-sources",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path, importer }) => {
        if (
          path === "@inf.codes/plugin-sdk" ||
          path === "@inf.codes/plugin-sdk/server"
        ) {
          return { path: sdk };
        }
        if (path === "@inf.codes/plugin-sdk/tools")
          return { path: join(import.meta.dir, "src/tools.ts") };
        if (importer === sdk && (path === "./resources" || path === "./files"))
          return { path: join(import.meta.dir, `src/${path.slice(2)}.ts`) };
        if (importer && !path.startsWith("./") && !path.startsWith("../")) {
          throw new Error(`Unsupported plugin import: ${path}`);
        }
        const file = localFile(
          directory,
          resolve(importer ? dirname(importer) : directory, path),
        );
        if (!/\.[jt]s$/.test(file))
          throw new Error(`Expected a JS/TS module: ${path}`);
        return { path: file };
      });
    },
  };
}

/** A literal array in JS/TS syntax. Migration files never execute during build. */
export function parseMigrations(source: string): Migration[] {
  const literal =
    /^\s*export\s+const\s+migrations\s*=\s*(\[[\s\S]*\])\s*;?\s*$/.exec(
      source,
    )?.[1];
  if (!literal) throw new Error("Expected export const migrations = [...]");
  const migrations = Bun.JSON5.parse(literal);
  if (
    !Array.isArray(migrations) ||
    migrations.some(
      (item, index) =>
        item?.version !== index + 1 ||
        !Array.isArray(item.sql) ||
        !item.sql.length ||
        item.sql.some((sql: unknown) => typeof sql !== "string" || !sql.trim()),
    )
  ) {
    throw new Error(
      "Expected consecutive migrations starting at 1 with non-empty SQL",
    );
  }
  return migrations;
}

export async function buildPlugin(root: string) {
  const directory = realpathSync(root);
  const manifest = await Bun.file(localFile(directory, "plugin.json")).json();
  if (!manifest.entries?.server) return;
  if (
    !Array.isArray(manifest.methods) ||
    !manifest.methods.length ||
    manifest.methods.some(
      (method: unknown) => typeof method !== "string" || !method.trim(),
    ) ||
    new Set(manifest.methods).size !== manifest.methods.length
  ) {
    throw new Error(
      `Expected unique public methods in ${directory}/plugin.json`,
    );
  }
  for (const name of ["migrations.ts", "migrations.js"]) {
    if (!existsSync(join(directory, name))) continue;
    if (manifest.migrations)
      throw new Error("Specify a single set of migrations");
    manifest.migrations = parseMigrations(
      await Bun.file(localFile(directory, name)).text(),
    );
  }

  const build = await Bun.build({
    entrypoints: [localFile(directory, manifest.entries.server)],
    target: "browser",
    format: "esm",
    env: "disable",
    tsconfigRaw: { compilerOptions: {} },
    plugins: [sources(directory)],
  });
  const [output] = build.outputs;
  if (!build.success || build.outputs.length !== 1 || !output)
    throw new AggregateError(build.logs);
  const js = await output.text();
  const scan = new Bun.Transpiler({ loader: "js" }).scan(js);
  if (scan.imports.length || !scan.exports.includes("default")) {
    throw new Error(
      "Server must be a self-contained ES module with a default export",
    );
  }

  const dist = join(directory, "dist");
  const server = join(dist, "server.js");
  const metadata = join(dist, "plugin.json");
  for (const path of [dist, server, metadata]) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlink: ${path}`);
    }
  }
  for (const entry of Object.values(manifest.binaries ?? {}) as {
    source: string;
    targets?: Record<string, string>;
    hashes?: Record<string, string>;
  }[]) {
    if (entry.source !== "bundled") continue;
    entry.hashes = {};
    for (const [platform, relative] of Object.entries(entry.targets ?? {})) {
      if (
        !/^bin\/[a-zA-Z0-9._/-]+$/.test(relative) ||
        relative
          .split("/")
          .some((part) => !part || part === "." || part === "..")
      )
        throw Error("Invalid bundled binary path");
      const src = localFile(directory, relative);
      let output = dist;
      for (const part of relative.split("/")) {
        output = join(output, part);
        if (lstatSync(output, { throwIfNoEntry: false })?.isSymbolicLink())
          throw Error("Refusing to overwrite binary symlink");
      }
      const data = await Bun.file(src).bytes();
      mkdirSync(dirname(output), { recursive: true });
      await Bun.write(output, data);
      chmodSync(output, 0o700);
      entry.hashes[platform] = new Bun.CryptoHasher("sha256")
        .update(data)
        .digest("hex");
    }
  }
  manifest.entries.server = "server.js";
  await Bun.write(server, js);
  await Bun.write(metadata, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest.id;
}

if (import.meta.main) {
  const chosen = Bun.argv.slice(2);
  const paths = chosen.length
    ? chosen
    : readdirSync(packages, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() &&
            existsSync(join(packages, entry.name, "plugin.json")),
        )
        .map((entry) => join(packages, entry.name));
  for (const path of paths) {
    const id = await buildPlugin(path);
    if (id) console.log(`Built server plugin ${id}`);
  }
}
