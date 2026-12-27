import { repo } from "./content";

export const releases = `${repo}/releases/latest`;
export const installers = [
  {
    id: "macos",
    name: "macOS",
    requirements: "13+ · Apple Silicon",
    suffix: "darwin-aarch64.dmg",
  },
  {
    id: "windows",
    name: "Windows",
    requirements: "x64",
    suffix: "windows-x86_64.exe",
  },
  {
    id: "linux",
    name: "Linux",
    requirements: "Debian / Ubuntu · x64",
    suffix: "linux-x86_64.deb",
  },
  {
    id: "android",
    name: "Android",
    requirements: "arm64 · x86_64",
    suffix: "android.apk",
  },
] as const;

type Asset = { name: string; state: string; size: number };
type Release = {
  tag_name: string;
  assets: Asset[];
  draft?: boolean;
  prerelease?: boolean;
};

// Only use a complete release. The API never supplies the redirect host or path.
export function installerPrefix(release: Release) {
  const tag = release.tag_name;
  if (
    release.draft ||
    release.prerelease ||
    typeof tag !== "string" ||
    !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)
  )
    return;
  const prefix = `inf-codes-${tag.slice(1)}-`;
  const uploaded = new Set(
    release.assets
      .filter((asset) => asset.state === "uploaded" && asset.size > 0)
      .map((asset) => asset.name),
  );
  if (
    uploaded.has("latest.json") &&
    installers.every(
      ({ suffix }) =>
        uploaded.has(prefix + suffix) && uploaded.has(`${prefix}${suffix}.sig`),
    )
  ) {
    return `${repo}/releases/download/${tag}/${prefix}`;
  }
}

// The production container is read-only. Share one request across all platforms.
export function downloadHandler(
  latest: () => Promise<Response>,
  now: () => number = Date.now,
) {
  let expires = 0;
  let pending: Promise<string | undefined> | undefined;
  let lastKnown: string | undefined;
  async function refresh() {
    try {
      const response = await latest();
      if (response.ok) {
        lastKnown = installerPrefix(await response.json()) ?? lastKnown;
      }
    } catch {
      // On a cold start during an outage, send visitors to the release page.
    }
    return lastKnown;
  }
  return async (platform: string) => {
    const installer = installers.find(({ id }) => id === platform);
    if (!installer) return new Response(null, { status: 404 });
    if (!pending || now() >= expires) {
      expires = now() + 300_000;
      pending = refresh();
    }
    const prefix = await pending;
    return Response.redirect(
      prefix ? prefix + installer.suffix : releases,
      302,
    );
  };
}
