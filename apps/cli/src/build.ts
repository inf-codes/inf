import { realpath } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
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
}

async function compile(root: string, file: string | undefined, app: boolean) {
  if (file === undefined) return null;
  const entry = await realpath(resolve(root, file));
  if (relative(root, entry).startsWith(".."))
    throw new Error("Entry is outside the plugin directory");

  const build = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "cjs",
    external: app
      ? ["react", "react/jsx-runtime", "@inf.codes/ui/components/button"]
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
    join(root, "inf.codes.plugin.json"),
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
