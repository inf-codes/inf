import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const app = resolve(import.meta.dir, "..");
const target = resolve(app, "../../target");
const moduleDir = join(app, "modules/inf-relay");
const dev = process.argv.includes("--dev");

function run(cmd: string[], cwd = app, extra: Record<string, string> = {}) {
  const result = Bun.spawnSync(cmd, {
    cwd,
    env: { ...process.env, ...extra },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  if (!result.success) process.exit(result.exitCode || 1);
}

function rust(triple: string, env: Record<string, string>) {
  run(
    [
      "cargo",
      "build",
      "--release",
      "--locked",
      "--target-dir",
      target,
      "--target",
      triple,
      "-p",
      "inf-codes-mobile",
    ],
    app,
    env,
  );
  return join(target, triple, "release");
}

function apple(simulator: boolean, archive: boolean) {
  if (
    archive &&
    (dev ||
      !process.env.INF_RELEASE_VERSION ||
      !process.env.INF_IOS_BUILD_NUMBER)
  )
    throw Error(
      "An archive requires a release version and TestFlight build number.",
    );
  const intel = simulator && process.arch === "x64";
  const triple = !simulator
    ? "aarch64-apple-ios"
    : intel
      ? "x86_64-apple-ios"
      : "aarch64-apple-ios-sim";
  const output = rust(triple, { IPHONEOS_DEPLOYMENT_TARGET: "16.4" });
  const lib = "libinf_codes_mobile.a";
  copyFileSync(join(output, lib), join(moduleDir, "ios", lib));
  run(["bun", "run", "init:ios"]);
  run(["pod", "install"], join(app, "ios"), { COCOAPODS_DISABLE_STATS: "1" });

  if (dev) return run(["expo", "run:ios", "--no-install"]);
  const team = process.env.APPLE_DEVELOPMENT_TEAM;
  const signing = simulator
    ? "CODE_SIGN_IDENTITY=-"
    : team && !archive
      ? `DEVELOPMENT_TEAM=${team}`
      : "CODE_SIGNING_ALLOWED=NO";
  run([
    "xcodebuild",
    "-workspace",
    "ios/infcodes.xcworkspace",
    "-scheme",
    "infcodes",
    "-configuration",
    "Release",
    "-sdk",
    simulator ? "iphonesimulator" : "iphoneos",
    "-destination",
    simulator ? "generic/platform=iOS Simulator" : "generic/platform=iOS",
    "-derivedDataPath",
    join(target, simulator ? "inf-ios-simulator" : "inf-ios"),
    ...(archive ? ["-archivePath", join(target, "infcodes.xcarchive")] : []),
    "ONLY_ACTIVE_ARCH=NO",
    intel ? "ARCHS=x86_64" : "ARCHS=arm64",
    signing,
    "COMPILER_INDEX_STORE_ENABLE=NO",
    "-quiet",
    archive ? "archive" : "build",
  ]);
}

const androidTargets = [
  ["arm64-v8a", "aarch64-linux-android"],
  ["x86_64", "x86_64-linux-android"],
] as const;

function android() {
  const ndk = process.env.ANDROID_NDK_HOME ?? process.env.NDK_HOME;
  const hosts: Record<string, string> = {
    darwin: "darwin-x86_64",
    linux: "linux-x86_64",
    win32: "windows-x86_64",
  };
  const host = hosts[process.platform];
  if (!ndk || !host)
    throw Error("Set ANDROID_NDK_HOME to an installed Android NDK.");
  const revision = readFileSync(join(ndk, "source.properties"), "utf8").match(
    /^Pkg\.Revision\s*=\s*([\d.]+)\s*$/m,
  )?.[1];
  if (!revision) throw Error("Could not read the Android NDK version.");
  const bin = join(ndk, "toolchains/llvm/prebuilt", host, "bin");
  for (const [abi, triple] of androidTargets) {
    const windows = process.platform === "win32";
    const compiler = join(bin, `${triple}24-clang${windows ? ".cmd" : ""}`);
    if (!existsSync(compiler)) throw Error(`Missing NDK compiler: ${compiler}`);
    const key = triple.replaceAll("-", "_");
    const output = rust(triple, {
      [`CC_${key}`]: compiler,
      [`AR_${key}`]: join(bin, windows ? "llvm-ar.exe" : "llvm-ar"),
      [`CARGO_TARGET_${key.toUpperCase()}_LINKER`]: compiler,
    });
    const lib = "libinf_codes_mobile.so";
    const dest = join(moduleDir, "android/src/main/jniLibs", abi);
    mkdirSync(dest, { recursive: true });
    copyFileSync(join(output, lib), join(dest, lib));
  }
  run(["bun", "run", "init:android"]);
  if (dev) return run(["expo", "run:android", "--no-install"]);
  run(
    [
      process.platform === "win32" ? "gradlew.bat" : "./gradlew",
      ":inf-relay:test",
      ":app:assembleRelease",
      `-PreactNativeArchitectures=${androidTargets.map(([abi]) => abi).join(",")}`,
      `-PndkVersion=${revision}`,
      ...(process.env.ANDROID_CMAKE_VERSION
        ? [`-Pandroid.cmakeVersion=${process.env.ANDROID_CMAKE_VERSION}`]
        : []),
      "-Pandroid.builder.sdkDownload=false",
    ],
    join(app, "android"),
  );
  const reports = new Bun.Glob("**/TEST-codes.inf.relay.ApkReleaseTest.xml");
  const results = join(moduleDir, "android/build/test-results");
  const ranTests =
    existsSync(results) &&
    Array.from(reports.scanSync({ cwd: results, absolute: true })).some(
      (file) => /<testcase\s/.test(readFileSync(file, "utf8")),
    );
  if (!ranTests) throw Error("Missing Android APK verification test results");
  console.log("Verified Android updater unit test report");
}

const platform = process.argv[2];
if (!["android", "ios", "simulator", "archive"].includes(platform))
  throw Error("Expected android, ios, simulator or archive.");
// The root Turbo tasks build the WebView first. Direct calls also work.
if (
  !process.env.TURBO_HASH ||
  !existsSync(resolve(app, "../app-frontend/dist-mobile/page.js"))
) {
  run(["bun", "run", "build:mobile"], resolve(app, "../app-frontend"));
}
if (platform === "android") android();
else apple(platform === "simulator", platform === "archive");
