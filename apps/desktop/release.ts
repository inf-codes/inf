import { constants } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { $, semver } from "bun";

const targets = {
  "darwin-aarch64": "app.tar.gz",
  "windows-x86_64": "exe",
  "linux-x86_64": "deb",
} as const;
const downloads = "https://github.com/inf-codes/inf/releases/download";

export function stableVersion(tag: string) {
  return /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(tag)?.[1];
}

export function assertNewer(version: string, previous: string[]) {
  for (const tag of previous) {
    const released = stableVersion(tag);
    if (released && semver.order(version, released) <= 0)
      throw Error(`v${version} must be newer than ${tag}`);
  }
}

export function releaseConfig(version: string, publicKey: string) {
  if (stableVersion(`v${version}`) !== version)
    throw Error("Invalid release version");
  const pubkey = publicKey.trim();
  const decoded = Buffer.from(pubkey, "base64");
  const [comment, key, ...extra] = decoded.toString().split(/\r?\n/);
  const bytes = Buffer.from(key ?? "", "base64");
  if (
    decoded.toString("base64") !== pubkey ||
    !comment.startsWith("untrusted comment:") ||
    extra.some(Boolean) ||
    bytes.length !== 42 ||
    bytes.toString("base64") !== key ||
    !["Ed", "ED"].includes(bytes.toString("ascii", 0, 2))
  )
    throw Error("Missing or invalid TAURI_SIGNING_PUBLIC_KEY");
  return { version, plugins: { updater: { pubkey } } };
}

function fileName(version: string, target: string, extension: string) {
  return `inf-codes-${version}-${target}.${extension}`;
}

// Keep the APK outside Tauri's platforms. Hash the final, Android-signed bytes.
export async function androidAsset(version: string, apk: Blob) {
  if (
    stableVersion(`v${version}`) !== version ||
    !apk.size ||
    apk.size > 256 * 1024 * 1024
  )
    throw Error("Invalid Android update");
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of apk.stream()) hash.update(chunk);
  return {
    url: `${downloads}/v${version}/${fileName(version, "android", "apk")}`,
    size: apk.size,
    sha256: hash.digest("hex"),
  };
}

// CI verifies the bytes with minisign before assembling the public manifest.
// Check the signed comment against the final asset name, including its target.
function releaseSignature(
  signatures: ReadonlyMap<string, string>,
  file: string,
  version: string,
) {
  const signature = signatures.get(file)?.trim();
  const decoded = Buffer.from(signature ?? "", "base64");
  const [comment, ...fields] = (
    decoded.toString().split(/\r?\n/)[2] ?? ""
  ).split("\t");
  const matches = (key: string, value: string) => {
    const values = fields.filter((field) => field.startsWith(`${key}:`));
    return values.length === 1 && values[0] === `${key}:${value}`;
  };
  if (
    !signature ||
    signature !== decoded.toString("base64") ||
    !comment.startsWith("trusted comment:") ||
    !matches("version", version) ||
    !matches("file", file)
  )
    throw Error(`Missing or mismatched signature for ${file}`);
  return signature;
}

export function manifest(
  version: string,
  signatures: ReadonlyMap<string, string>,
) {
  const platforms: Record<string, { signature: string; url: string }> = {};
  for (const [target, extension] of Object.entries(targets)) {
    const file = fileName(version, target, extension);
    const signature = releaseSignature(signatures, file, version);
    platforms[target] = { signature, url: `${downloads}/v${version}/${file}` };
  }
  return { version, platforms };
}

async function build(version: string, bundle: string) {
  const expected = { app: "darwin-arm64", nsis: "win32-x64", deb: "linux-x64" };
  if (
    expected[bundle as keyof typeof expected] !==
    `${process.platform}-${process.arch}`
  )
    throw Error(`Unexpected host for ${bundle}`);

  const config = releaseConfig(
    version,
    process.env.TAURI_SIGNING_PUBLIC_KEY ?? "",
  );
  const path = resolve(
    process.env.RUNNER_TEMP ?? "target",
    "tauri.release.json",
  );
  await Bun.write(path, JSON.stringify(config));
  await $`bun run --cwd apps/desktop build --config ${path} --bundles ${bundle} -- --locked`;
}

// The APK is signed with its Android certificate before entering this directory.
// It receives a detached signature too, but is never a Tauri update target.
export function releaseFiles(version: string, files: string[]) {
  return [
    ...Object.entries(targets),
    ["darwin-aarch64", "dmg"],
    ["android", "apk"],
  ].map(([target, suffix]) => {
    const matches = files.filter((file) => file.endsWith(`.${suffix}`));
    if (matches.length !== 1) throw Error(`Expected one .${suffix} package`);
    return { source: matches[0], name: fileName(version, target, suffix) };
  });
}

async function collect(version: string) {
  const files = Array.from(
    new Bun.Glob("**/*").scanSync({ cwd: "bundles", onlyFiles: true }),
  );
  await mkdir("release");
  for (const { source, name } of releaseFiles(version, files)) {
    const src = join("bundles", source);
    if (!Bun.file(src).size) throw Error(`Empty package: ${src}`);
    await copyFile(src, join("release", name), constants.COPYFILE_EXCL);
  }
}

if (import.meta.main) {
  const [operation, argument] = Bun.argv.slice(2);
  const version = stableVersion(process.env.GITHUB_REF_NAME ?? "");
  if (operation === "version") {
    console.log(`version=${version ?? ""}`);
  } else if (!version) {
    throw Error("Expected a stable vX.Y.Z tag");
  } else if (operation === "build") {
    await build(version, argument);
  } else if (operation === "collect") {
    assertNewer(version, JSON.parse(argument));
    await collect(version);
  } else if (operation === "manifest") {
    const signatures = new Map<string, string>();
    for (const file of new Bun.Glob("*.sig").scanSync("release")) {
      signatures.set(
        file.slice(0, -4),
        await Bun.file(join("release", file)).text(),
      );
    }
    const apk = fileName(version, "android", "apk");
    releaseSignature(signatures, apk, version);
    releaseSignature(
      signatures,
      fileName(version, "darwin-aarch64", "dmg"),
      version,
    );
    const latest = {
      ...manifest(version, signatures),
      android: await androidAsset(version, Bun.file(join("release", apk))),
      pub_date: new Date().toISOString(),
    };
    await Bun.write("release/latest.json", JSON.stringify(latest, null, 2));
  } else {
    throw Error("Unknown desktop release operation");
  }
}
