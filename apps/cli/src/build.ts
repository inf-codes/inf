import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { SettingsPage } from "@inf.codes/plugin-sdk/catalog";
import type { Json } from "@inf.codes/plugin-sdk/rpc";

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

async function sourceFile(root: string, file: string) {
  const resolved = await realpath(resolve(root, file));
  const path = relative(root, resolved);
  if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path))
    throw new Error("Entry is outside the plugin directory");
  const info = await stat(resolved);
  if (!info.isFile() || info.size > 1024 * 1024)
    throw new Error("Invalid plugin source or file size");
  return resolved;
}

async function compile(root: string, file: string | undefined, app: boolean) {
  if (file === undefined) return null;
  const entry = await sourceFile(root, file);

  const build = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "cjs",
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

export async function buildPackage(directory: string) {
  const root = await realpath(directory);
  const { server, app, ...manifest } = (await Bun.file(
    await sourceFile(root, "inf.codes.plugin.json"),
  ).json()) as Source;
  if (!manifest.id || manifest.api !== 1 || (!server && !app)) {
    throw new Error("Invalid inf.codes.plugin.json");
  }

  const bundle = {
    manifest,
    app: await compile(root, app, true),
    server: await compile(root, server, false),
  };
  if (Buffer.byteLength(JSON.stringify(bundle)) > 512 * 1024)
    throw new Error("Plugin exceeds 512 KiB");
  return bundle as { manifest: { id: string } } & Record<string, Json>;
}
