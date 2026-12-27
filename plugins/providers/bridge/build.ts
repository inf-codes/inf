import { copyFile, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { packageManager } from "../../../package.json";
import { hostIds, probeEnvironment } from "./worker";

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
} satisfies Record<(typeof hostIds)[number], string>;
const dist = join(import.meta.dir, "dist");

function verified(bytes: ArrayBuffer, digest: string) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex") === digest;
}

async function ensureHosts() {
  await mkdir(dist, { recursive: true });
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
}

export function pinnedRuntime(manager: string) {
  const version = /^bun@(\d+\.\d+\.\d+)$/.exec(manager)?.[1];
  if (!version) throw Error("Expected an exact Bun version in packageManager");
  return version;
}

// Use the compiler's native versioned target. Bun resolves the host platform
// and caches the requested runtime without replacing the developer's Bun.
export function runtimeFlags(installed: string, version: string) {
  return installed === version ? [] : [`--target=bun-v${version}`];
}

export function verifyProbe(success: boolean, output: string, version: string) {
  if (!success) throw Error("Provider worker self-check failed");
  const result = JSON.parse(output);
  if (
    result?.runtime !== version ||
    result.protocolVersion !== 2 ||
    !Array.isArray(result.providers) ||
    result.providers.length !== hostIds.length ||
    !hostIds.every((id) => result.providers.includes(id))
  )
    throw Error("Incompatible provider worker");
}

async function buildWorker() {
  const version = pinnedRuntime(packageManager);
  const rust = Bun.spawnSync(["rustc", "-vV"]);
  const triple = rust.stdout.toString().match(/^host: ([\w.-]+)/m)?.[1];
  if (!rust.success || !triple) throw Error("Unable to determine Rust host");
  await ensureHosts();
  const suffix = process.platform === "win32" ? ".exe" : "";
  const bin = `inf-codes-provider${suffix}`;
  const staged = join(dist, `.inf-codes-provider-${process.pid}.next${suffix}`);
  const build = Bun.spawn(
    [
      process.execPath,
      "build",
      "worker.ts",
      "--compile",
      ...runtimeFlags(Bun.version, version),
      "--legal-comments=inline",
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      "--no-compile-autoload-tsconfig",
      "--no-compile-autoload-package-json",
      "--outfile",
      staged,
    ],
    {
      cwd: import.meta.dir,
      stderr: "inherit",
      stdout: "inherit",
    },
  );
  if ((await build.exited) !== 0) throw Error("Provider worker build failed");

  // Embedding a bundle can invalidate the launcher's linker signature on macOS.
  // Ad hoc signing uses no developer identity or keychain. Tauri can still
  // replace it when signing the final application.
  if (process.platform === "darwin") {
    const signing = Bun.spawnSync([
      "/usr/bin/codesign",
      "--force",
      "--sign",
      "-",
      "--identifier",
      "codes.inf.provider",
      staged,
    ]);
    if (
      !signing.success ||
      !Bun.spawnSync(["/usr/bin/codesign", "--verify", "--strict", staged])
        .success
    )
      throw Error("Provider worker ad hoc signing failed");
  }

  // Do not truncate a working executable, even when a provider import is
  // missing or the compiler exits successfully with an unusable runtime.
  const probe = Bun.spawnSync([staged, "--self-check"], {
    cwd: dist,
    env: probeEnvironment(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
    timeout: 20_000,
  });
  verifyProbe(probe.success, probe.stdout.toString(), version);

  // Tauri identifies external binaries by Rust's host triple. The standalone
  // server instead starts the binary next to its own executable.
  const target = join(import.meta.dir, "../../../target/release");
  await mkdir(target, { recursive: true });
  const copies = [
    join(dist, `inf-codes-provider-${triple}${suffix}`),
    join(target, bin),
  ].map((destination) => ({
    destination,
    next: `${destination}.${process.pid}.next`,
  }));
  for (const { next } of copies) await copyFile(staged, next);
  for (const { next, destination } of copies) await rename(next, destination);
  await rename(staged, join(dist, bin));
  console.log(`Provider worker verified (Bun ${version}, bridge v2, SQLite)`);
}

if (import.meta.main) await buildWorker();
