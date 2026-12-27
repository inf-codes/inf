import { expect, test } from "bun:test";
import { downloadHandler, installerPrefix, releases } from "../app/installers";

const packages = {
  macos: "darwin-aarch64.dmg",
  windows: "windows-x86_64.exe",
  linux: "linux-x86_64.deb",
  android: "android.apk",
};

function release(version = "0.1.0") {
  const files = Object.values(packages).flatMap((suffix) => {
    const name = `inf-codes-${version}-${suffix}`;
    return [name, `${name}.sig`];
  });
  return {
    tag_name: `v${version}`,
    assets: [...files, "latest.json"].map((name) => ({
      name,
      state: "uploaded",
      size: 42,
      browser_download_url: "https://example.org/ignore",
    })),
  };
}

test("downloads share a lookup, target the public installers and advance with releases", async () => {
  let time = 0;
  let calls = 0;
  const download = downloadHandler(
    async () => Response.json(release(calls++ === 0 ? "0.1.0" : "0.2.1")),
    () => time,
  );
  for (const version of ["0.1.0", "0.2.1"]) {
    await Promise.all(
      Object.entries(packages).map(async ([platform, suffix]) => {
        const response = await download(platform);
        expect(response.status).toBe(302);
        expect(response.headers.get("location")).toBe(
          `https://github.com/inf-codes/inf/releases/download/v${version}/inf-codes-${version}-${suffix}`,
        );
      }),
    );
    time += 300_000;
  }
  expect(calls).toBe(2);
});

test("invalid platforms never trigger a release request", async () => {
  let calls = 0;
  const download = downloadHandler(async () => {
    calls++;
    return Response.json(release());
  });
  for (const key of ["ios", "__proto__", "constructor", "../macos", "MacOS"]) {
    expect((await download(key)).status).toBe(404);
  }
  expect(calls).toBe(0);
});

test("only complete, stable installer sets can become a download destination", () => {
  expect(installerPrefix({ ...release(), draft: true })).toBeUndefined();
  expect(installerPrefix({ ...release(), prerelease: true })).toBeUndefined();
  const { tag_name, assets } = release();
  for (const asset of assets) {
    expect(
      installerPrefix({ tag_name, assets: assets.filter((a) => a !== asset) }),
    ).toBeUndefined();
  }
  for (const version of ["0.1.0-rc.1", "01.2.3", "0.1.1/other", "0.1.1?x=3"]) {
    expect(installerPrefix(release(version))).toBeUndefined();
  }
  for (const change of [
    { size: 0 },
    { state: "starter" },
    { name: "other.apk" },
  ]) {
    const data = release();
    Object.assign(data.assets[3], change);
    expect(installerPrefix(data)).toBeUndefined();
  }
});

test("outages use the release page on a cold start or the last complete release", async () => {
  let time = 0;
  const download = downloadHandler(
    async () => {
      if (time === 0) return new Response(null, { status: 403 });
      if (time === 300_000) return Response.json(release());
      throw new Error("offline");
    },
    () => time,
  );
  expect((await download("macos")).headers.get("location")).toBe(releases);
  time += 300_000;
  const first = (await download("macos")).headers.get("location");
  expect(first).toEndWith("darwin-aarch64.dmg");
  time += 300_000;
  expect((await download("macos")).headers.get("location")).toBe(first);
});
