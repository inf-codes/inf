import { existsSync, readdirSync, watch } from "node:fs";
import { join, resolve, sep } from "node:path";
import { syncCompanions } from "../../scripts/voice/local";
import { buildServer, readPlugin } from "../plugin-sdk/build";
import { buildView, viewCode } from "./bundle";
import policy from "./distribution.json";
import { pluginMedia } from "./plugin-media";

type Server = Awaited<ReturnType<typeof buildServer>>;
export type PluginEdit = {
  id: string;
  server?: Server;
  viewVersion?: string;
  js?: string;
  css?: string;
};

// Keep generated files out of both Tauri's asset watcher and the source tree.
// Compare against the actual startup bundles, including edits made while
// Cargo was compiling. Saving CSS alone must not remount a React component.
export async function watchPlugins(
  root: string,
  dist: string,
  catalog: Server[],
  publish: (edit: PluginEdit) => void,
  report: (folder: string, error: unknown) => void = (folder, error) =>
    console.error(`[plugins] ${folder} failed to build`, error),
  prepareCompanions: () => Promise<void> = syncCompanions,
) {
  const views = new Map(
    Object.entries(policy.views).map(([id, folder]) => [folder, id]),
  );
  const servers = new Map(catalog.map((p) => [p.manifest.id, p]));
  const previous = new Map<string, PluginEdit>();
  const dirty = new Set<string>();
  let running = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;

  async function rebuild(folder: string) {
    const dir = join(root, folder);
    const { server, view } = await readPlugin(dir);
    const id: string = views.get(folder) ?? server?.id;
    if (!id || (!views.has(folder) && !servers.has(id))) return;
    const before = previous.get(folder) ?? {
      id,
      server: servers.get(id),
      ...(views.has(folder) && {
        js: await Bun.file(join(dist, `${id}.js`)).text(),
        css: await Bun.file(join(dist, `${id}.css`)).text(),
      }),
    };
    if (
      before.id !== id ||
      (server && server.id !== id) ||
      Boolean(server) !== servers.has(id) ||
      Boolean(view) !== views.has(folder)
    )
      throw Error("Restart after changing the plugin ID or type");
    const next: PluginEdit = { id };
    if (
      Array.isArray(server?.permissions) &&
      server.permissions.includes("companion.request")
    )
      await prepareCompanions();
    if (server) next.server = await buildServer(dir, server);
    if (view) {
      const media =
        id === "inf.marketplace" ? JSON.stringify(await pluginMedia()) : "{}";
      const outputs = await buildView(id, dir, view, media);
      Object.assign(next, await viewCode(outputs));
    }
    // Another save during compilation supersedes this entire pair.
    if (closed || dirty.has(folder)) return;
    const edit: PluginEdit = { id };
    if (JSON.stringify(before.server) !== JSON.stringify(next.server))
      edit.server = next.server;
    if (before.js !== next.js) {
      edit.js = next.js;
      // Combined plugins take their version from the activated server.
      if (view && !server) edit.viewVersion = view.version;
    }
    // Send a complete stylesheet on JS replacements too. The last build
    // might have compiled successfully but failed during view setup.
    if (edit.js !== undefined || before.css !== next.css) edit.css = next.css;
    if (edit.server || edit.js !== undefined || edit.css !== undefined)
      publish(edit);
    previous.set(folder, next);
  }

  async function flush() {
    if (running) return;
    running = true;
    while (!closed && dirty.size) {
      const [folder] = dirty;
      dirty.delete(folder);
      try {
        await rebuild(folder);
      } catch (error) {
        report(folder, error);
      }
    }
    running = false;
  }

  const folders = readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        existsSync(join(root, entry.name, "plugin.json")),
    )
    .map((entry) => entry.name);
  const watcher = watch(root, { recursive: true }, (_, filename) => {
    if (filename) {
      const [folder, ...path] = filename.split(sep);
      if (
        !folders.includes(folder) ||
        path.some((part) =>
          /^(?:\.|node_modules$|dist$|target$|tests?$)/.test(part),
        ) ||
        /(?:\.test\.[jt]sx?|~|\.sw[op])$/.test(filename)
      )
        return;
      dirty.add(folder);
      if (
        folders.includes(policy.views["inf.marketplace"]) &&
        /(?:plugin\.json|\.(?:png|webp|jpe?g|svg|gif|avif))$/i.test(filename)
      )
        dirty.add(policy.views["inf.marketplace"]);
    } else for (const folder of folders) dirty.add(folder);
    clearTimeout(timer);
    timer = setTimeout(flush, 75);
  });
  for (const folder of folders) dirty.add(folder);
  await flush();
  return () => {
    closed = true;
    clearTimeout(timer);
    watcher.close();
  };
}

if (import.meta.main) {
  const catalog = await Bun.file(Bun.argv[2]).json();
  const stop = await watchPlugins(
    resolve(import.meta.dir, "../../plugins"),
    join(import.meta.dir, "dist"),
    catalog,
    (edit) => console.log(JSON.stringify(edit)),
  );
  // Tauri owns the pipe. Even an ungraceful exit closes the write end.
  process.stdin.once("end", stop).resume();
  console.error("[plugins] Watching local plugin sources");
}
