import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildPlugin } from "../../../packages/plugin-sdk/build";

export const root = resolve(import.meta.dir, "../../..");
export const target = resolve(root, process.env.CARGO_TARGET_DIR ?? "target");
export const executable = join(
  target,
  "debug",
  process.platform === "win32" ? "inf-core.exe" : "inf-core",
);
export const productionCatalog = join(root, "apps/desktop/dist/plugins.json");
// Compile test fixtures only for this process. Desktop and marketplace builds
// enumerate plugins/ exclusively and never see the fixture catalog.
const fixture = join(root, "packages/plugin-sdk/tests/fixtures/echo");
await buildPlugin(fixture);
export const catalog = join(newProfile(), "fixtures.json");
await Bun.write(
  catalog,
  JSON.stringify([
    ...(await Bun.file(productionCatalog).json()),
    {
      manifest: await Bun.file(join(fixture, "dist/plugin.json")).json(),
      source: await Bun.file(join(fixture, "dist/server.js")).text(),
    },
  ]),
);

export function newProfile() {
  const path = join(
    process.env.BB_THREAD_STORAGE ?? tmpdir(),
    `inf-test-${crypto.randomUUID()}`,
  );
  mkdirSync(path, { mode: 0o700 });
  return path;
}

// Exercise the historical no-assistant path without shipping Notebook in
// the app, the default test catalog or the public directory.
export async function withNotebook(profile = newProfile()) {
  const file = join(profile, "notebook.json");
  const id = "inf.provider-notes";
  await Bun.write(
    file,
    JSON.stringify([
      ...(await Bun.file(catalog).json()),
      {
        manifest: {
          id,
          version: "1.0.0",
          entries: { server: "server.js" },
          permissions: ["provider.run"],
          provider: { id, name: "No assistant" },
          methods: ["provider.run", "provider.respond"],
        },
        source: 'export default async () => ({status:"completed"})',
      },
    ]),
  );
  return start(profile, file);
}

export function start(
  profile = newProfile(),
  plugins = catalog,
  env?: Record<string, string>,
  binary = executable,
) {
  const proc = Bun.spawn([binary, "--profile", profile, "--plugins", plugins], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    // A test profile must never pick up the developer's real CLIs.
    env: {
      ...(env ?? process.env),
      INF_DISABLE_PROVIDER_DISCOVERY:
        env?.INF_DISABLE_PROVIDER_DISCOVERY ?? "1",
    },
  });
  const reader = proc.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let id = 0;
  let previous = Promise.resolve();
  async function exchange(method: string, params: object) {
    proc.stdin.write(`${JSON.stringify({ id: ++id, method, params })}\n`);
    await proc.stdin.flush();
    while (!buffer.includes("\n")) {
      const result = await reader.read();
      if (result.done) throw Error(await new Response(proc.stderr).text());
      buffer += result.value;
    }
    const end = buffer.indexOf("\n");
    const frame = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (frame.id !== id) throw Error("Mismatched RPC response");
    if (frame.error)
      throw Object.assign(Error(frame.error.message), frame.error);
    return frame.result;
  }
  function call(method: string, params: object = {}) {
    const result = previous.then(() => exchange(method, params));
    previous = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  const plugin = (plugin: string, method: string, params: object = {}) =>
    call("plugin.call", { plugin, method, params });
  const conversation = (method: string, params: object = {}) =>
    plugin("inf.conversation", method, params);

  return {
    proc,
    profile,
    call,
    plugin,
    conversation,
    useEchoFixture: () =>
      conversation("setDefaultProvider", {
        providerId: "inf.provider-test",
        expectedRevision: 0,
      }),
    open: (title = "First chat") =>
      plugin("inf.projects", "open", { path: root, title }),
    async waitFor(turnId: string, status: string) {
      for (let attempt = 0; attempt < 160; attempt++) {
        const { turns } = await call("state.snapshot");
        const turn = turns.find((t: { id: string }) => t.id === turnId);
        if (turn?.status === status) return turn;
        if (turn?.status === "failed") throw Error(turn.error);
        await Bun.sleep(20);
      }
      throw Error(`Timed out waiting for ${status}`);
    },
    async stop() {
      if (proc.exitCode === null) await proc.stdin.end();
      await proc.exited;
    },
  };
}
