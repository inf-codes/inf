import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dir, "../../..");
export const target = resolve(root, process.env.CARGO_TARGET_DIR ?? "target");
export const executable = join(
  target,
  "debug",
  process.platform === "win32" ? "inf-core.exe" : "inf-core",
);
export const catalog = join(root, "apps/desktop/dist/plugins.json");

export function newProfile() {
  const path = join(
    process.env.BB_THREAD_STORAGE ?? tmpdir(),
    `inf-test-${crypto.randomUUID()}`,
  );
  mkdirSync(path, { mode: 0o700 });
  return path;
}

export function start(profile = newProfile(), plugins = catalog) {
  const proc = Bun.spawn(
    [executable, "--profile", profile, "--plugins", plugins],
    {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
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
