import { copyFile, mkdir, rename } from "node:fs/promises";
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
const upstream = join(dist, revision);

async function source(file: string) {
  const local = Bun.file(join(upstream, file));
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
      sources[file] = bytes;
    }
  }
  if (hash.digest("hex") !== sourceDigest)
    throw Error("TinyASR source integrity check failed");
  for (const [file, bytes] of Object.entries(sources))
    await Bun.write(join(upstream, file), bytes);

  const local = ["main.rs", "version.txt", "build.ts", "BUILD.md"];
  await Bun.Archive.write(
    join(dist, "tinyasr-source.tar.gz"),
    {
      ...Object.fromEntries(
        Object.entries(sources).map(([file, bytes]) => [
          `tinyasr/${file}`,
          bytes,
        ]),
      ),
      ...Object.fromEntries(
        local.map((file) => [file, Bun.file(join(import.meta.dir, file))]),
      ),
    },
    { compress: "gzip" },
  );
  await Bun.write(join(dist, "LICENSE.tinyasr"), sources.LICENSE);
}

function run(cmd: string[]) {
  const result = Bun.spawnSync(cmd, {
    cwd: import.meta.dir,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
    timeout: 180_000,
  });
  if (!result.success) throw Error(`TinyASR build failed at ${cmd[0]}`);
  return result.stdout.toString().trim();
}

async function build() {
  const triple = run(["rustc", "--print", "host-tuple"]);
  if (!/^[\w.-]+$/.test(triple)) throw Error("Unknown Rust host");
  const version = (
    await Bun.file(join(import.meta.dir, "version.txt")).text()
  ).trim();
  if (!version.includes(revision)) throw Error("Mismatched TinyASR revision");
  await prepare();

  // No Cargo dependency on the GPL library and no upstream build scripts.
  const flags = [
    "rustc",
    "--edition=2024",
    "-Copt-level=3",
    "-Ccodegen-units=1",
    "--remap-path-prefix",
    `${import.meta.dir}=.`,
  ];
  const library = join(dist, "libtinyasr.rlib");
  run([
    ...flags,
    "--crate-name=tinyasr",
    "--crate-type=rlib",
    "--cfg",
    'feature="std"',
    join(upstream, "src/lib.rs"),
    "-o",
    library,
  ]);
  const cli = [...flags, "--extern", `tinyasr=${library}`, "main.rs"];
  const suffix = process.platform === "win32" ? ".exe" : "";
  if (Bun.argv.includes("--test")) {
    const test = join(dist, `tests${suffix}`);
    run([...cli, "--test", "-o", test]);
    console.log(run([test]));
  }

  const bin = "inf-codes-tinyasr";
  const staged = join(dist, `${bin}-${process.pid}${suffix}`);
  run([
    ...cli,
    "--crate-name=inf_codes_tinyasr",
    "-Cstrip=symbols",
    "-o",
    staged,
  ]);
  if (run([staged, "--version"]) !== version)
    throw Error("Unexpected TinyASR version");
  const hash = new Bun.CryptoHasher("sha256")
    .update(await Bun.file(staged).bytes())
    .digest("hex");
  const target = join(import.meta.dir, "../../../target/release");
  await mkdir(target, { recursive: true });
  const next = join(target, `${bin}.${process.pid}.next`);
  await copyFile(staged, next);
  await rename(next, join(target, bin + suffix));
  await rename(staged, join(dist, `${bin}-${triple}${suffix}`));
  await Bun.write(join(dist, `${triple}.sha256`), `${version}\n${hash}\n`);
  console.log(`Verified ${version} (${triple})`);
}

if (import.meta.main) await build();
