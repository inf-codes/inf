/// <reference path="./sdk-source.d.ts" />
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { SettingsPage } from "@inf.codes/plugin-sdk/catalog";
import type { Json } from "@inf.codes/plugin-sdk/rpc";
import appSdk from "../../packages/app/plugin-sdk/src/app" with {
  type: "text",
};
import serverSdk from "../../packages/app/plugin-sdk/src/server" with {
  type: "text",
};

// A standalone folder has no workspace links. Embed only the two public
// helpers used by external plugins, from the same SDK as the host.
const sdk: Bun.BunPlugin = {
  name: "inf-codes-plugin-sdk",
  setup(build) {
    const filter = /^@inf\.codes\/plugin-sdk\/(app|server)$/;
    const namespace = "inf-sdk";
    build.onResolve({ filter }, ({ path }) => ({ path, namespace }));
    build.onLoad({ filter, namespace }, ({ path }) => ({
      contents: path.endsWith("/app") ? appSdk : serverSdk,
      loader: "ts",
    }));
  },
};

interface Source {
  api: number;
  id: string;
  title: string;
  version: string;
  slot?: string;
  app?: string;
  server?: string;
  methods?: string[];
  calls?: string[];
  settings?: SettingsPage[];
}

export class PluginBuildError extends Error {
  constructor(
    readonly code: "entry" | "changed" | "size",
    message: string,
  ) {
    super(message);
  }
}

async function sourceFile(root: string, file: string) {
  const resolved = await realpath(resolve(root, file));
  const path = relative(root, resolved);
  if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path))
    throw new PluginBuildError(
      "entry",
      "Entry is outside the plugin directory",
    );
  const info = await stat(resolved);
  if (!info.isFile() || info.size > 1024 * 1024)
    throw new PluginBuildError("entry", "Invalid plugin source or file size");
  return resolved;
}

async function compile(root: string, file: string | undefined, app: boolean) {
  if (file === undefined) return null;
  const entry = await sourceFile(root, file).catch((error) => {
    if (error instanceof PluginBuildError) throw error;
    throw new PluginBuildError("entry", "Could not read the plugin entry");
  });

  const build = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "cjs",
    env: "disable",
    plugins: [sdk],
    external: app
      ? [
          "react",
          "react/jsx-runtime",
          ...["button", "badge", "input", "label", "textarea"].map(
            (name) => `@inf.codes/ui/components/${name}`,
          ),
        ]
      : [],
    minify: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    throw: false,
  });
  if (!build.success)
    throw new AggregateError(build.logs, build.logs.join("\n"));
  if (build.outputs.length !== 1)
    throw new Error("Each entry must be self-contained");
  return build.outputs[0].text();
}

export async function buildPackage(directory: string, reviewedDigest?: string) {
  const root = await realpath(directory);
  const source = await Bun.file(
    await sourceFile(root, "inf.codes.plugin.json"),
  ).bytes();
  if (
    reviewedDigest !== undefined &&
    new Bun.CryptoHasher("sha256").update(source).digest("hex") !==
      reviewedDigest
  )
    throw new PluginBuildError("changed", "The plugin manifest changed");

  const { server, app, ...manifest } = JSON.parse(
    new TextDecoder().decode(source),
  ) as Source;
  if (!manifest.id || manifest.api !== 1 || (!server && !app)) {
    throw new Error("Invalid inf.codes.plugin.json");
  }

  const bundle = {
    manifest,
    app: await compile(root, app, true),
    server: await compile(root, server, false),
  };
  if (Buffer.byteLength(JSON.stringify(bundle)) > 512 * 1024)
    throw new PluginBuildError("size", "Plugin exceeds 512 KiB");
  return bundle as { manifest: { id: string; version: string } } & Record<
    string,
    Json
  >;
}
