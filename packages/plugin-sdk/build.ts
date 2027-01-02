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
import {
  checkSkills,
  compileSkills,
  isMethodExport,
  type Skill,
  type SkillSource,
} from "./skills";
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
        if (path === "@inf.codes/plugin-sdk/acp")
          return { path: join(import.meta.dir, "src/acp.ts") };
        if (path === "@inf.codes/plugin-sdk/themes")
          return { path: join(import.meta.dir, "src/themes.ts") };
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

// These private hooks run automatically. Validate both the source manifest
// and direct server builds before any code enters a signed release.
function checkTurnHooks(
  input: SkillSource & {
    entries: { server?: string };
    methods?: string[];
    viewPermissions?: string[];
    provider?: unknown;
    optional?: boolean;
  },
) {
  for (const [field, grant] of [
    ["context", "context.provide"],
    ["admission", "turns.admit"],
    ["queuePolicy", "turns.schedule"],
  ] as const) {
    const hook = input[field];
    const granted =
      Array.isArray(input.permissions) && input.permissions.includes(grant);
    if (
      Array.isArray(input.viewPermissions) &&
      input.viewPermissions.includes(grant)
    )
      throw Error(`${grant} is a server permission`);
    if (hook === undefined && !granted) continue;
    if (
      !input.entries.server ||
      !granted ||
      !hook ||
      typeof hook !== "object" ||
      Array.isArray(hook) ||
      Object.keys(hook).some(
        (key) =>
          key !== "method" &&
          !(
            field === "context" &&
            key === "selectedOnly" &&
            typeof input.context?.selectedOnly === "boolean"
          ),
      ) ||
      !Object.hasOwn(hook, "method") ||
      !isMethodExport(input, hook.method)
    ) {
      throw Error(
        `Expected ${grant} and an exported ${field} method on a server plugin`,
      );
    }
  }
  if (
    input.context &&
    (input.provider || input.context.method === input.admission?.method)
  )
    throw Error("Context requires a dedicated method on a non-provider plugin");
  const peerGrants = ["peers.read", "peers.call", "peers.receive"];
  if (
    peerGrants.some(
      (p) =>
        input.viewPermissions?.includes(p) ||
        (!input.entries.server && input.permissions?.includes(p)),
    )
  )
    throw Error("Peer permissions require a server entry");
  if (
    !!input.permissions?.includes("peers.receive") !==
    !!input.methods?.includes("peer.handle")
  )
    throw Error("Peer handlers require both peers.receive and peer.handle");
  if (
    input.queuePolicy &&
    (input.provider ||
      input.optional ||
      input.queuePolicy.method === input.context?.method ||
      input.queuePolicy.method === input.admission?.method)
  )
    throw Error(
      "queuePolicy requires a dedicated method on a required non-provider plugin",
    );
}

// A release has one source of identity and metadata. Keep backend declarations
// out of the WebView, and never turn UI permissions into server capabilities.
export async function readPlugin(root: string) {
  const directory = realpathSync(root);
  const manifest = await Bun.file(localFile(directory, "plugin.json")).json();
  const { minAppVersion, minCoreVersion, ...source } = manifest;
  for (const minimum of [minAppVersion, minCoreVersion]) {
    if (
      minimum !== undefined &&
      (typeof minimum !== "string" ||
        !/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(minimum))
    )
      throw Error("Plugin minimum versions must use major.minor.patch");
  }
  const { entries, requires, viewPermissions, ...backend } = source;
  if ("unified" in manifest || "serverPermissions" in manifest)
    throw Error("unified and serverPermissions are generated by the packer");
  if (!entries || (!entries.server && !entries.view))
    throw Error("Expected a server or view entry");
  checkSkills(manifest);
  checkTurnHooks(manifest);
  if (!("server" in entries) || !("view" in entries || "style" in entries)) {
    if ("viewPermissions" in manifest || (entries.server && requires))
      throw Error(
        "Only a combined plugin can declare separate view permissions",
      );
    return entries.server ? { server: source } : { view: manifest };
  }
  const uniqueStrings = (list: unknown) =>
    Array.isArray(list) &&
    list.every((p) => typeof p === "string" && p.trim()) &&
    new Set(list).size === list.length;
  if (
    ![entries.server, entries.view, entries.style].every(
      (s) => typeof s === "string" && s.trim(),
    ) ||
    requires?.uiApi !== "^1.0.0" ||
    !uniqueStrings(requires?.slots) ||
    !uniqueStrings(viewPermissions) ||
    !uniqueStrings(backend.permissions)
  )
    throw Error(
      "Combined plugins require server, view, style, requires (uiApi ^1.0.0 and slots), permissions and viewPermissions",
    );
  const metadata = Object.fromEntries(
    [
      "id",
      "version",
      "name",
      "description",
      "author",
      "category",
      "icon",
      "usage",
      "readme",
      "keywords",
      "screenshots",
    ]
      .filter((field) => Object.hasOwn(backend, field))
      .map((field) => [field, backend[field]]),
  );
  return {
    server: { ...backend, entries: { server: entries.server } },
    view: {
      ...metadata,
      ...(minAppVersion && { minAppVersion }),
      requires,
      entries: { view: entries.view, style: entries.style },
      permissions: viewPermissions,
      serverPermissions: backend.permissions,
      unified: true,
    },
  };
}

interface ServerManifest extends SkillSource {
  id: string;
  version: string;
  entries: { server: string };
  provider?: { id: string; name: string; optional?: boolean };
  methods: string[];
  migrations?: Migration[];
  binaries?: Record<
    string,
    {
      source: string;
      install?: string | Record<string, unknown>;
      targets?: Record<string, string>;
      hashes?: Record<string, string>;
    }
  >;
}

export async function buildServer(
  root: string,
  input: ServerManifest,
  writeDist = false,
) {
  const directory = realpathSync(root);
  checkSkills(input);
  checkTurnHooks(input);
  const { skills, ...rest } = structuredClone(input);
  const manifest: Omit<ServerManifest, "skills"> & { skills?: Skill[] } = rest;
  if (
    !Array.isArray(manifest.methods) ||
    (!manifest.methods.length && !skills?.length) ||
    manifest.methods.some(
      (method: unknown) => typeof method !== "string" || !method.trim(),
    ) ||
    new Set(manifest.methods).size !== manifest.methods.length
  ) {
    throw new Error(
      `Expected unique public methods in ${directory}/plugin.json`,
    );
  }
  if (skills) manifest.skills = compileSkills(directory, input);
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

  manifest.entries.server = "server.js";
  const result = { manifest, source: js };
  const binaries = Object.values(manifest.binaries ?? {});
  // Resolve the release descriptor while compiling the plugin. Hosts and
  // signed catalogs see immutable pins, never a path supplied by a client.
  for (const entry of binaries) {
    if (typeof entry.install !== "string") continue;
    if (entry.source !== "installed" || !entry.install.endsWith(".json"))
      throw Error("Expected a JSON release descriptor for an installed binary");
    const file = Bun.file(localFile(directory, entry.install));
    if (file.size > 64 * 1024)
      throw Error("Binary release descriptor too large");
    const descriptor = await file.json();
    if (!descriptor?.version || !descriptor?.targets)
      throw Error("Missing binary package version or targets");
    entry.install = descriptor;
  }
  if (!writeDist) {
    if (binaries.some((entry) => entry.source === "bundled"))
      throw Error("Signed combined releases cannot include bundled binaries");
    return result;
  }
  const dist = join(directory, "dist");
  const server = join(dist, "server.js");
  const metadata = join(dist, "plugin.json");
  for (const path of [dist, server, metadata]) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlink: ${path}`);
    }
  }
  for (const entry of binaries) {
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
  await Bun.write(server, js);
  await Bun.write(metadata, `${JSON.stringify(manifest, null, 2)}\n`);
  return result;
}

export async function buildPlugin(root: string) {
  const { server } = await readPlugin(root);
  if (!server) return;
  return (await buildServer(root, server, true)).manifest.id;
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
