import { copyFile, mkdir, rename } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { packageManager } from "../../../package.json";
import { injectInlineImages, injectText } from "./prepare";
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
const generated = {
  codex: "48e2813e2b9f74f990a18b5684fc85d7f018deb0161eb505499fc6ee61e12bf3",
  acp: "7b0fed7311931fed9bc9e1302ea2ed8318364f5a621a71dec067e74171c0eeb9",
  "claude-code":
    "6259ecb3d2dbecafd7ab3fb6aa790f860afdfed23bc5d4e43c06c1d14c68ee6a",
  pi: "a04b1d2ba5eb40e13321b4d4394a19ce1728b285340943ebac8002d65f39442d",
};
const dist = join(import.meta.dir, "dist");
const root = resolve(import.meta.dir, "../../..");
type Mode = "build" | "desktop" | "check";

function verified(bytes: ArrayBuffer | string, digest: string) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex") === digest;
}

export function prepareHost(id: (typeof hostIds)[number], bytes: ArrayBuffer) {
  if (!verified(bytes, hosts[id]))
    throw Error(`Provider module integrity check failed: ${id}`);
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const images = injectInlineImages(id, source);
  const bundle = id === "codex" ? injectText(images) : images;
  if (!verified(bundle, generated[id]))
    throw Error(`Provider adapter integrity check failed: ${id}`);
  return bundle;
}

async function ensureHosts(mode: Mode) {
  if (mode === "build") await mkdir(dist, { recursive: true });
  let archive: Map<string, Blob> | undefined;
  for (const id of hostIds) {
    const path = join(dist, `${id}-host.js`);
    const raw = Bun.file(path);
    const cached = await raw.exists();
    if (!cached && !archive) {
      if (mode !== "build")
        throw Error(
          `Missing cached ${id} host. Run bun run build:providers first.`,
        );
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
    const bytes = cached
      ? await raw.arrayBuffer()
      : await archive
          ?.get(
            `package/server/dist/builtin-plugins/provider-${id}/dist/host.js`,
          )
          ?.arrayBuffer();
    if (!bytes) throw Error(`Missing provider module: ${id}`);
    const bundle = prepareHost(id, bytes);
    if (!cached) await Bun.write(path, bytes);
    const output = join(dist, `${id}-inline-host.js`);
    if (
      (await Bun.file(output)
        .text()
        .catch(() => undefined)) !== bundle
    ) {
      if (mode === "check") throw Error(`Outdated provider adapter: ${id}`);
      await Bun.write(output, bundle);
    }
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
    result.plainTextVersion !== 1 ||
    !Array.isArray(result.providers) ||
    result.providers.length !== hostIds.length ||
    !hostIds.every((id) => result.providers.includes(id))
  )
    throw Error("Incompatible provider worker");
}

// Track shared plugin code and dynamic imports. The pinned host digests are
// in this script. Generated adapters are verified separately, never inputs
// to the source fingerprint.
export function workerSources(imports: string[]) {
  return [
    import.meta.path,
    join(import.meta.dir, "prepare.ts"),
    ...imports.map((input) => resolve(root, input)),
  ]
    .filter((input) => !input.startsWith(dist + sep))
    .sort();
}

async function workerSource(triple: string, mode: Mode) {
  const build = await Bun.build({
    root,
    entrypoints: [join(import.meta.dir, "worker.ts")],
    target: "bun",
    metafile: true,
  });
  if (!build.metafile) throw Error("Missing provider worker dependencies");
  const hash = new Bun.CryptoHasher("sha256")
    .update(triple)
    .update(packageManager);
  for (const input of workerSources(Object.keys(build.metafile.inputs))) {
    if (mode === "desktop") console.log(`cargo:rerun-if-changed=${input}`);
    hash.update(relative(root, input)).update(await digest(input));
  }
  return hash.digest("hex");
}

async function digest(path: string) {
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
  return hash.digest("hex");
}

export async function currentWorker(
  stamp: Blob,
  source: string,
  binaries: [string, string],
) {
  try {
    const saved = JSON.parse(await stamp.text());
    if (saved.source !== source) return false;
    for (const binary of binaries)
      if ((await digest(binary)) !== saved.binary) return false;
    return true;
  } catch {
    return false;
  }
}

function probeWorker(binary: string, version: string) {
  const probe = Bun.spawnSync([binary, "--self-check"], {
    cwd: dist,
    env: probeEnvironment(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
    timeout: 25_000,
  });
  verifyProbe(probe.success, probe.stdout.toString(), version);
}

async function buildWorker(mode: Mode) {
  const version = pinnedRuntime(packageManager);
  const rust = Bun.spawnSync(["rustc", "-vV"]);
  const triple = rust.stdout.toString().match(/^host: ([\w.-]+)/m)?.[1];
  if (!rust.success || !triple) throw Error("Unable to determine Rust host");
  await ensureHosts(mode);
  const suffix = process.platform === "win32" ? ".exe" : "";
  const bin = `inf-codes-provider${suffix}`;
  const worker = join(dist, bin);
  const external = join(dist, `inf-codes-provider-${triple}${suffix}`);
  const stamp = join(dist, "worker.json");
  const source = await workerSource(triple, mode);
  if (
    mode !== "build" &&
    (await currentWorker(Bun.file(stamp), source, [worker, external]))
  ) {
    if (mode === "check") probeWorker(worker, version);
    console.log(
      `Provider worker current (Bun ${version}, bridge v2, plain text v1)`,
    );
    return;
  }
  if (mode === "check")
    throw Error("Outdated provider worker. Run bun run build:providers.");

  const staged = join(dist, `.inf-codes-provider-${process.pid}.next${suffix}`);
  const build = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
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
  if (
    process.platform === "darwin" &&
    (mode === "build" ||
      !Bun.spawnSync(["/usr/bin/codesign", "--verify", "--strict", staged])
        .success)
  ) {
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
  probeWorker(staged, version);
  const binary = await digest(staged);

  // Tauri identifies external binaries by Rust's host triple. The standalone
  // server instead starts the binary next to its own executable.
  const destinations = [external];
  if (mode === "build") {
    const target = join(import.meta.dir, "../../../target/release");
    await mkdir(target, { recursive: true });
    destinations.push(join(target, bin));
  }
  const copies = destinations.map((destination) => ({
    destination,
    next: `${destination}.${process.pid}.next`,
  }));
  for (const { next } of copies) await copyFile(staged, next);
  for (const { next, destination } of copies) await rename(next, destination);
  await rename(staged, worker);
  const next = `${stamp}.${process.pid}.next`;
  await Bun.write(next, JSON.stringify({ source, binary }));
  await rename(next, stamp);
  console.log(
    `Provider worker verified (Bun ${version}, bridge v2, SQLite, plain text v1)`,
  );
}

if (import.meta.main) {
  // Bun emits paths relative to the current directory in both the bundle and
  // metafile. Cargo and the package script start in different directories.
  process.chdir(root);
  const flag = process.argv[2];
  if (flag && flag !== "--desktop" && flag !== "--check")
    throw Error("Expected --desktop or --check");
  await buildWorker(
    flag === "--desktop" ? "desktop" : flag === "--check" ? "check" : "build",
  );
}
