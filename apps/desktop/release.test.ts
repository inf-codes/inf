import { expect, test } from "bun:test";
import {
  androidAsset,
  assertNewer,
  manifest,
  releaseConfig,
  releaseFiles,
  stableVersion,
} from "./release";
import tauri from "./src-tauri/tauri.conf.json";
import linux from "./src-tauri/tauri.linux.conf.json";

test("the Debian upgrade keeps the installed package and restart path", () => {
  // v1.0.0 runs the original executable again after dpkg replaces the package.
  expect(tauri.productName).toBe("inf.codes");
  expect(linux.mainBinaryName).toBe("inf-codes-desktop");
});

test("the Android entry pins the tagged APK and hashes its exact bytes", async () => {
  const apk = new Blob(["a", "bc"]);
  expect(await androidAsset("0.1.1", apk)).toEqual({
    url: "https://github.com/inf-codes/inf/releases/download/v0.1.1/inf-codes-0.1.1-android.apk",
    size: 3,
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  });
  await expect(androidAsset("0.1.1", new Blob())).rejects.toThrow();
  await expect(androidAsset("0.1.1-rc.1", apk)).rejects.toThrow();
});

test("only stable Git tags with a strictly increasing version can be published", () => {
  expect(stableVersion("v0.1.10")).toBe("0.1.10");
  for (const tag of [
    "main",
    "1.2.3",
    "V1.2.3",
    "v1.2",
    "v01.2.3",
    "v1.0.0-rc.1",
    "v1.2.3+build",
    "v1.2.3/extra",
    "v1.2.3\nversion=9.9.9",
  ]) {
    expect(stableVersion(tag)).toBeUndefined();
  }
  expect(() => assertNewer("0.1.10", [])).not.toThrow();
  expect(() => assertNewer("0.1.10", ["v0.1.9", "mobile-v2"])).not.toThrow();
  for (const version of ["0.1.9", "0.1.10"]) {
    expect(() => assertNewer(version, ["v0.1.10", "v0.1.1"])).toThrow();
  }
});

test("the release overlay accepts a Tauri public key and does not replace the endpoint", () => {
  const key = Buffer.concat([Buffer.from("Ed"), Buffer.alloc(40)]).toString(
    "base64",
  );
  const pubkey = Buffer.from(`untrusted comment: fixture\n${key}\n`).toString(
    "base64",
  );
  expect(releaseConfig("1.2.3", `${pubkey}\n`)).toEqual({
    version: "1.2.3",
    plugins: { updater: { pubkey } },
  });
  expect(() => releaseConfig("1.2.3-rc.1", pubkey)).toThrow();
  for (const invalid of [
    "",
    "two lines\nnext",
    "broken",
    key,
    Buffer.from(
      `untrusted comment: fixture\n${Buffer.alloc(42).toString("base64")}\n`,
    ).toString("base64"),
    pubkey.slice(0, -8),
  ]) {
    expect(() => releaseConfig("1.2.3", invalid)).toThrow();
  }
});

const files = [
  "inf-codes-0.1.10-darwin-aarch64.app.tar.gz",
  "inf-codes-0.1.10-windows-x86_64.exe",
  "inf-codes-0.1.10-linux-x86_64.deb",
];

test("the public release requires exactly one installer per platform and the update archive", () => {
  const input = [
    "mac/inf.codes.app.tar.gz",
    "win/app.exe",
    "deb/app.deb",
    "mac/app.dmg",
    "android/app.apk",
  ];
  expect(releaseFiles("0.1.10", input).map(({ name }) => name)).toEqual([
    ...files,
    "inf-codes-0.1.10-darwin-aarch64.dmg",
    "inf-codes-0.1.10-android.apk",
  ]);
  for (const file of input) {
    expect(() =>
      releaseFiles(
        "0.1.10",
        input.filter((item) => item !== file),
      ),
    ).toThrow();
    expect(() => releaseFiles("0.1.10", [...input, `copy/${file}`])).toThrow();
  }
});

function comment(file: string, version: string) {
  return Buffer.from(
    `test\nplaceholder\ntrusted comment: timestamp:123\tfile:${file}\tversion:${version}\nplaceholder\n`,
  ).toString("base64");
}

test("all Tauri targets use immutable versioned package URLs and their own signatures", () => {
  const signatures = new Map(
    files.map((file) => [file, comment(file, "0.1.10")]),
  );
  const release = manifest("0.1.10", signatures);
  expect(release.version).toBe("0.1.10");
  expect(Object.keys(release.platforms).sort()).toEqual([
    "darwin-aarch64",
    "linux-x86_64",
    "windows-x86_64",
  ]);
  for (const file of files) {
    const target = file.slice("inf-codes-0.1.10-".length).split(".")[0];
    expect(release.platforms[target]).toEqual({
      url: `https://github.com/inf-codes/inf/releases/download/v0.1.10/${file}`,
      signature: comment(file, "0.1.10"),
    });
  }
});

test("incomplete builds, swapped signatures and signed version mismatches block publication", () => {
  const signatures = new Map(
    files.map((file) => [file, comment(file, "0.1.10")]),
  );
  for (const invalid of [
    "",
    "broken",
    comment(files[1], "0.1.10"),
    comment(files[0], "0.1.9"),
    comment(files[0], "0.1.10\tversion:0.1.9"),
  ]) {
    signatures.set(files[0], invalid);
    expect(() => manifest("0.1.10", signatures)).toThrow();
  }
  signatures.delete(files[0]);
  expect(() => manifest("0.1.10", signatures)).toThrow();
});
