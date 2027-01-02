import { copyFile, lstat, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { $ } from "bun";

const directory = resolve(
  import.meta.dir,
  "../..",
  process.env.CARGO_TARGET_DIR ?? "target",
  "debug",
);
const stamp = join(directory, "inf-voice.companions");

// Fingerprint the actual dependency graph. A settings-only edit should not
// compile a native binary. Changes to imported service code must do so.
export async function companionVersion(
  entry = join(import.meta.dir, "companions.ts"),
) {
  const bundle = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    minify: true,
  });
  if (!bundle.success || bundle.outputs.length !== 1 || !bundle.outputs[0].hash)
    throw Error("Could not bundle packaged handlers");
  return bundle.outputs[0].hash;
}

export async function syncCompanions() {
  const version = await companionVersion();
  const file = Bun.file(stamp);
  const executable = join(
    directory,
    process.platform === "win32" ? "inf-voice.exe" : "inf-voice",
  );
  if (
    (await file.exists()) &&
    (await file.text()) === version &&
    (await Bun.file(executable).exists())
  )
    return;
  await $`${process.execPath} --no-env-file --no-install --no-macros ${join(import.meta.dir, "build.ts")} debug`.quiet();
}

export async function publishDebugHelper(built: string, version: string) {
  if (process.platform === "darwin") {
    // At startup the local app hard-links the debug helper. APFS copyFile
    // replaces the original inode, leaving a running app on the previous build.
    const dest = join(
      directory,
      "local/inf.codes.app/Contents/MacOS/inf-voice",
    );
    const old = await lstat(dest).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (old) {
      if (
        !old.isFile() ||
        (await realpath(dest)) !==
          join(
            await realpath(directory),
            "local/inf.codes.app/Contents/MacOS/inf-voice",
          )
      )
        throw Error("Unexpected local helper path");
      const current = await lstat(built);
      if (old.ino !== current.ino || old.dev !== current.dev)
        await copyFile(built, dest);
    }
  }
  await Bun.write(stamp, version);
}
