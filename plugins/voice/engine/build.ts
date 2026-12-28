import { copyFile, mkdir, rename, utimes } from "node:fs/promises";
import { join } from "node:path";

// The Git repository also contains over a gigabyte of model weights. Only
// these source files go into the standalone CLI and its source distribution.
const revision = "39021c5372df3d311c9968583c60331e03ab097b";
const sourceDigest =
  "7347fbdacbc3e00e61b53213e75f2d6695c5dd5c613b92b3feb91f05277b69fb";
const files = [
  "Cargo.toml",
  "LICENSE",
  "README.md",
  "include/tinyasr.h",
  "include/tinylid.h",
  "src/compat.rs",
  "src/context.rs",
  "src/fbank.rs",
  "src/ffi.rs",
  "src/file.rs",
  "src/kernels.rs",
  "src/lib.rs",
  "src/lid/ffi.rs",
  "src/lid/gemm.rs",
  "src/lid/mod.rs",
  "src/model.rs",
  "src/no_std_runtime.rs",
  "src/onnx.rs",
  "src/par.rs",
  "src/pool.rs",
  "src/session.rs",
  "src/text.rs",
  "src/tinypar.rs",
  "src/vad.rs",
  "src/zapformer.rs",
];
const dist = join(import.meta.dir, "dist");
const sourceDir = join(dist, revision);

async function source(file: string) {
  const local = Bun.file(join(sourceDir, "tinyasr", file));
  if (await local.exists()) return local.bytes();
  const response = await fetch(
    `https://raw.githubusercontent.com/dkaraush/tinyasr/${revision}/${file}`,
    { redirect: "error", signal: AbortSignal.timeout(60_000) },
  );
  if (!response.ok)
    throw Error(`Cannot fetch TinyASR ${file} (${response.status})`);
  return response.bytes();
}

async function prepare() {
  const hash = new Bun.CryptoHasher("sha256");
  const sources: Record<string, Uint8Array> = {};
  for (let i = 0; i < files.length; i += 5) {
    const group = files.slice(i, i + 5);
    const contents = await Promise.all(group.map(source));
    for (const [j, file] of group.entries()) {
      const bytes = contents[j];
      hash.update(`${file}\0${bytes.length}\0`).update(bytes);
      sources[`tinyasr/${file}`] = bytes;
    }
  }
  if (hash.digest("hex") !== sourceDigest)
    throw Error("TinyASR source integrity check failed");
  // Compile the same relative paths that users get in the source archive.
  // Normalize only the staged copies so repeat builds produce the same tar.
  for (const file of ["main.rs", "version.txt", "build.ts", "BUILD.md"])
    sources[file] = await Bun.file(join(import.meta.dir, file)).bytes();
  const archive: Record<string, Bun.BunFile> = {};
  for (const [file, bytes] of Object.entries(sources)) {
    const path = join(sourceDir, file);
    await Bun.write(path, bytes);
    await utimes(path, 0, 0);
    archive[file] = Bun.file(path);
  }
  await Bun.Archive.write(join(dist, "tinyasr-source.tar.gz"), archive, {
    compress: "gzip",
  });
  await Bun.write(join(dist, "LICENSE.tinyasr"), sources["tinyasr/LICENSE"]);
}

function run(cmd: string[]) {
  const result = Bun.spawnSync(cmd, {
    cwd: sourceDir,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
    timeout: 180_000,
  });
  if (!result.success) throw Error(`TinyASR build failed at ${cmd[0]}`);
  return result.stdout.toString().trim();
}

async function checksum(path: string) {
  return new Bun.CryptoHasher("sha256")
    .update(await Bun.file(path).bytes())
    .digest("hex");
}

async function build() {
  const version = (
    await Bun.file(join(import.meta.dir, "version.txt")).text()
  ).trim();
  if (!version.includes(revision)) throw Error("Mismatched TinyASR revision");
  await prepare();
  const triple = run(["rustc", "--print", "host-tuple"]);
  if (!/^[\w.-]+$/.test(triple)) throw Error("Unknown Rust host");

  // No Cargo dependency on the GPL library and no upstream build scripts.
  const flags = [
    "rustc",
    "--edition=2024",
    "-Copt-level=3",
    "-Ccodegen-units=1",
  ];
  const library = "libtinyasr.rlib";
  run([
    ...flags,
    "--crate-name=tinyasr",
    "--crate-type=rlib",
    "--cfg",
    'feature="std"',
    "tinyasr/src/lib.rs",
    "-o",
    library,
  ]);
  const cli = [...flags, "--extern", `tinyasr=${library}`];
  const suffix = process.platform === "win32" ? ".exe" : "";
  if (Bun.argv.includes("--test")) {
    const test = join(dist, `tests${suffix}`);
    run([...cli, "--test", "main.rs", "-o", test]);
    console.log(run([test]));
  }

  const bin = "inf-codes-tinyasr";
  // The macOS linker derives the ad hoc signature identifier from this name.
  const staged = join(sourceDir, bin + suffix);
  run([
    ...cli,
    "--crate-name=inf_codes_tinyasr",
    "-Cstrip=symbols",
    "main.rs",
    "-o",
    bin + suffix,
  ]);
  if (run([staged, "--version"]) !== version)
    throw Error("Unexpected TinyASR version");
  const hash = await checksum(staged);
  // Unbundled Tauri and server executables both look beside their own binary.
  for (const profile of ["debug", "release"]) {
    const target = join(import.meta.dir, "../../../target", profile);
    await mkdir(target, { recursive: true });
    const next = join(target, `${bin}.${process.pid}.next`);
    await copyFile(staged, next);
    if ((await checksum(next)) !== hash)
      throw Error(`Invalid TinyASR copy for ${profile}`);
    await rename(next, join(target, bin + suffix));
  }
  await rename(staged, join(dist, `${bin}-${triple}${suffix}`));
  const stamp = Bun.file(join(dist, `${triple}.sha256`));
  const contents = `${version}\n${hash}\n`;
  if (!(await stamp.exists()) || (await stamp.text()) !== contents)
    await Bun.write(stamp, contents);
  console.log(`Verified ${version} (${triple})`);
}

if (import.meta.main) await build();
