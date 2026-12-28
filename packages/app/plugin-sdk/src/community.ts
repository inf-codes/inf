export const community = "inf-community";
export const communityIndex =
  "https://raw.githubusercontent.com/inf-codes/inf/main/plugin-marketplace/community.json";

export type Screenshot = { path: string; alt: string };
export type CommunityPlugin = {
  id: string;
  title: string;
  version: string;
  description: string;
  category: string;
  tags: string[];
  source: string;
  sha256: string;
  screenshots?: Screenshot[];
};

const pinned =
  /^https:\/\/raw\.githubusercontent\.com\/([a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99})\/[a-f0-9]{40}\//;

function safePath(path: string) {
  return path
    .split("/")
    .every((part) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part));
}

// The approved owner stays stable when an update pins a different commit.
export function communityRepo(source: string) {
  const match = pinned.exec(source);
  if (
    !match ||
    match[1].toLowerCase() === "inf-codes/inf" ||
    source.length > 512 ||
    !source.endsWith(".json") ||
    !safePath(source.slice(match[0].length))
  )
    throw new Error(
      "Expected an author's public raw GitHub JSON URL pinned to a full commit",
    );
  return `https://github.com/${match[1]}`;
}

export function screenshotSource(source: string, path: string) {
  communityRepo(source);
  if (!safePath(path) || path.length > 256 || !/\.(png|jpe?g|webp)$/.test(path))
    throw new Error("Invalid screenshot path");
  return `${source.split("/").slice(0, 6).join("/")}/${path}`;
}

export function stableVersion(version: string) {
  return /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(version);
}

export function newerVersion(next: string, current: string) {
  if (!stableVersion(next) || !stableVersion(current)) return false;
  const before = current.split(".").map(Number);
  for (const [i, part] of next.split(".").map(Number).entries()) {
    if (part !== before[i]) return part > before[i];
  }
  return false;
}
