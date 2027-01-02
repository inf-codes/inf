import { copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { $ } from "bun";
import { packageManager } from "../../package.json";
import { companionVersion, publishDebugHelper } from "./local";

// Retain the old MIT adapter and both integrity pins. No npm lifecycle scripts
// or other provider modules run during extraction.
const version = "0.52.0";
const integrity =
  "2EwkbNZceNoGGfTqrbJRYrxbsL/iTsPLrALzS29Gxf0AsdGxHLE6FVdqiJuWuMoLbzRwDtO54XdU39361g5R9g==";
const digest =
  "010035fff1be92a767c4311f61b4fbbfc3606383cfdd5ef954e25e926d2cbc12";
const dist = join(import.meta.dir, "dist");
const file = Bun.file(join(dist, "codex-host.js"));
const sha = (bytes: ArrayBuffer) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
if (!(await file.exists()) || sha(await file.arrayBuffer()) !== digest) {
  const url = `https://registry.npmjs.org/bb-app/-/bb-app-${version}.tgz`;
  const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok)
    throw Error(`Voice adapter fetch failed (${response.status})`);
  const bytes = await response.arrayBuffer();
  if (
    new Bun.CryptoHasher("sha512").update(bytes).digest("base64") !== integrity
  )
    throw Error("Voice package integrity check failed");
  const path =
    "package/server/dist/builtin-plugins/provider-codex/dist/host.js";
  const host = (await new Bun.Archive(bytes).files(path)).get(path);
  if (!host || sha(await host.arrayBuffer()) !== digest)
    throw Error("Voice adapter integrity check failed");
  await Bun.write(file, host);
}
const triple = (await $`rustc -vV`.text()).match(/^host: ([\w.-]+)/m)?.[1];
if (!triple) throw Error("Expected Rust host triple");
const ext = process.platform === "win32" ? ".exe" : "";
const output = join(dist, `inf-voice-${triple}${ext}`);
const runtime = packageManager.split("@")[1];
const mode = Bun.argv[2];
const versionStamp = mode === "debug" ? await companionVersion() : undefined;
const flags = runtime === Bun.version ? [] : [`--target=bun-v${runtime}`];
await $`${process.execPath} --no-env-file build worker.ts --compile ${flags} --legal-comments=inline --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --outfile ${output}`.cwd(
  import.meta.dir,
);
if (process.platform === "darwin") await $`codesign --force --sign - ${output}`;
const probe = await $`${output} --self-check`.text();
if (probe.trim() !== "inf-voice-v1") throw Error("Voice helper check failed");
if (mode === "debug" || mode === "release") {
  const directory = resolve(
    import.meta.dir,
    "../..",
    process.env.CARGO_TARGET_DIR ?? "target",
    mode,
  );
  await mkdir(directory, { recursive: true });
  const built = join(directory, `inf-voice${ext}`);
  await copyFile(output, built);
  if (versionStamp) await publishDebugHelper(built, versionStamp);
}
