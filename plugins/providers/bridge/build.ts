import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

// Only the four MIT host modules are embedded. Do not execute package scripts,
// import the desktop app, or depend on a bb installation on the user's machine.
const release = "0.52.0";
const integrity =
  "2EwkbNZceNoGGfTqrbJRYrxbsL/iTsPLrALzS29Gxf0AsdGxHLE6FVdqiJuWuMoLbzRwDtO54XdU39361g5R9g==";
const hosts = {
  acp: "eed264e63c18449db7b6abb8198ab7267ed69f4c896776647a1893cef8fa2e7b",
  "claude-code":
    "aaacce990fcf2b08424a60d68684a00e959839928ded3516409a850c636282d7",
  codex: "010035fff1be92a767c4311f61b4fbbfc3606383cfdd5ef954e25e926d2cbc12",
  pi: "d281502c40049f02f995ba69797719d44e42c0b07a4b2f510e945726c4015fd3",
};
const dist = join(import.meta.dir, "dist");
await mkdir(dist, { recursive: true });

function verified(bytes: ArrayBuffer, digest: string) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex") === digest;
}

let archive: Map<string, Blob> | undefined;
for (const [id, digest] of Object.entries(hosts)) {
  const path = join(dist, `${id}-host.js`);
  if (
    (await Bun.file(path).exists()) &&
    verified(await Bun.file(path).arrayBuffer(), digest)
  )
    continue;
  if (!archive) {
    const response = await fetch(
      `https://registry.npmjs.org/bb-app/-/bb-app-${release}.tgz`,
      { signal: AbortSignal.timeout(90_000) },
    );
    if (!response.ok)
      throw Error(`Cannot fetch provider modules (${response.status})`);
    const bytes = await response.arrayBuffer();
    if (
      new Bun.CryptoHasher("sha512").update(bytes).digest("base64") !==
      integrity
    )
      throw Error("Provider package integrity check failed");
    archive = await new Bun.Archive(bytes).files(
      "package/server/dist/builtin-plugins/provider-*/dist/host.js",
    );
  }
  const bytes = await archive
    .get(`package/server/dist/builtin-plugins/provider-${id}/dist/host.js`)
    ?.arrayBuffer();
  if (!bytes || !verified(bytes, digest))
    throw Error(`Provider module integrity check failed: ${id}`);
  await Bun.write(path, bytes);
}
const suffix = process.platform === "win32" ? ".exe" : "";
const bin = `inf-codes-provider${suffix}`;
const build = Bun.spawn(
  [
    process.execPath,
    "build",
    "worker.ts",
    "--compile",
    "--legal-comments=inline",
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
    "--no-compile-autoload-tsconfig",
    "--no-compile-autoload-package-json",
    "--outfile",
    join(dist, bin),
  ],
  {
    cwd: import.meta.dir,
    stderr: "inherit",
    stdout: "inherit",
  },
);
if ((await build.exited) !== 0) throw Error("Provider worker build failed");

// Tauri identifies external binaries by Rust's host triple. The standalone
// server instead starts the binary next to its own executable.
const version = Bun.spawnSync(["rustc", "-vV"]);
const triple = version.stdout.toString().match(/^host: ([\w.-]+)/m)?.[1];
if (!triple) throw Error("Unable to determine Rust host");
const target = join(import.meta.dir, "../../../target/release");
await mkdir(target, { recursive: true });
await copyFile(
  join(dist, bin),
  join(dist, `inf-codes-provider-${triple}${suffix}`),
);
await copyFile(join(dist, bin), join(target, bin));
