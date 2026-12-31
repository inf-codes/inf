import { join, resolve } from "node:path";

const dir = import.meta.dir;
const root = resolve(dir, "../..");
const platform = Bun.argv[2];
const target = resolve(root, process.env.CARGO_TARGET_DIR ?? "target");
const modulePath = join(dir, "modules", "inf-relay");
function run(args: string[]) {
  const p = Bun.spawnSync(args, {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (p.exitCode) process.exit(p.exitCode);
}
if (platform === "ios" || platform === "sim") {
  // Match Expo and the InfRelay pod, including native dependencies built by cc.
  process.env.IPHONEOS_DEPLOYMENT_TARGET = "16.4";
  const arch =
    platform === "ios" ? "aarch64-apple-ios" : "aarch64-apple-ios-sim";
  run([
    "cargo",
    "build",
    "--locked",
    "-p",
    "inf-transport",
    "--release",
    "--target",
    arch,
  ]);
  await Bun.write(
    join(modulePath, "ios/libinf_transport.a"),
    Bun.file(join(target, arch, "release/libinf_transport.a")),
  );
} else if (platform === "android") {
  run([
    "cargo",
    "ndk",
    "-t",
    "arm64-v8a",
    "-t",
    "x86_64",
    "-o",
    join(modulePath, "android/src/main/jniLibs"),
    "build",
    "--release",
    "--locked",
    "-p",
    "inf-transport",
  ]);
} else throw Error("Expected ios, sim or android");
run(["bun", "apps/mobile/embed.ts"]);
