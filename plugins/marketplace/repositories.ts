import type { PluginMetadata } from "@inf.codes/ui-runtime";

export type Repository = { id: string; repository: string };
export type RepositoryMetadata = PluginMetadata & {
  version?: string;
  permissions?: string[];
  viewPermissions?: string[];
};

const github = "https://github.com/";
const maxBytes = 128 * 1024;
const hour = 60 * 60 * 1000;

export function repositoryUrl(value?: string) {
  if (typeof value !== "string") return;
  const match =
    /^https:\/\/github\.com\/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9][a-z0-9._-]{0,99})\/?$/i.exec(
      value,
    );
  if (!match || match[2].includes("..") || /\.git$/i.test(match[2])) return;
  return `${github}${match[1]}/${match[2]}`;
}

function text(value: unknown, limit: number) {
  if (typeof value !== "string") return;
  const trimmed = value.trim();
  if (trimmed && trimmed.length <= limit) return trimmed;
}

function asset(value: unknown, extension: RegExp) {
  const path = text(value, 256)?.replace(/^\.\//, "");
  if (
    path &&
    extension.test(path) &&
    path.split("/").every((part) => /^[\w-][\w. -]*$/.test(part))
  )
    return path;
}

const image = (path: unknown) =>
  asset(path, /\.(webp|png|jpe?g|gif|svg|avif)$/i);
function images(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 12)
    .map(image)
    .filter((path) => path !== undefined);
}

// Project untrusted JSON onto the display fields only. Never cache or run entries,
// hooks, binaries or any other executable declarations from a public repository.
function metadata(input: unknown, id: string) {
  if (!input || typeof input !== "object") return;
  const data = input as Record<string, unknown>;
  if (data.id !== id) return;
  const result: RepositoryMetadata = {};
  for (const [field, limit] of [
    ["name", 120],
    ["description", 2048],
    ["author", 120],
    ["category", 64],
    ["usage", 4096],
  ] as const) {
    const value = text(data[field], limit);
    if (value) result[field] = value;
  }
  if (!result.name && !result.description) return;
  const version = text(data.version, 64);
  if (version && /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version))
    result.version = version;
  for (const field of ["keywords", "permissions", "viewPermissions"] as const) {
    const values = data[field];
    if (
      Array.isArray(values) &&
      values.length <= 64 &&
      values.every((item) => text(item, 192))
    )
      result[field] = values.map((value) => value.trim());
  }
  const icon = text(data.icon, 256);
  const glyph = icon && /^ph:[a-z0-9-]+$/.test(icon) ? icon : image(icon);
  if (glyph) result.icon = glyph;
  const readme = asset(data.readme, /\.(md|markdown|txt)$/i);
  if (readme) result.readme = readme;
  const shots = data.screenshots;
  if (Array.isArray(shots)) {
    const paths = images(shots);
    if (paths.length) result.screenshots = paths;
  } else if (shots && typeof shots === "object") {
    const locales: Record<string, string[]> = {};
    for (const [lang, list] of Object.entries(shots).slice(0, 12)) {
      if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(lang)) continue;
      const paths = images(list);
      if (paths.length) locales[lang] = paths;
    }
    if (Object.keys(locales).length) result.screenshots = locales;
  }
  return result;
}

function raw(repository: string) {
  return `https://raw.githubusercontent.com/${repository.slice(github.length)}/HEAD/`;
}

function links(data: RepositoryMetadata, repository: string) {
  const resolved = { ...data };
  const path = (file: string) =>
    file.split("/").map(encodeURIComponent).join("/");
  const url = (file: string) => raw(repository) + path(file);
  if (data.icon && !data.icon.startsWith("ph:")) resolved.icon = url(data.icon);
  if (data.readme)
    resolved.readme = `${repository}/blob/HEAD/${path(data.readme)}`;
  if (data.screenshots)
    resolved.screenshots = Array.isArray(data.screenshots)
      ? data.screenshots.map(url)
      : Object.fromEntries(
          Object.entries(data.screenshots).map(([lang, files]) => [
            lang,
            files.map(url),
          ]),
        );
  return resolved;
}

async function download({ id, repository }: Repository, signal?: AbortSignal) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, 8000);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const response = await fetch(`${raw(repository)}plugin.json`, {
      signal: controller.signal,
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    });
    if (!response.ok || !response.body) return;
    const reader = response.body.getReader();
    const bytes = new Uint8Array(maxBytes);
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > maxBytes) return;
      bytes.set(value, length);
      length += value.byteLength;
    }
    const json = new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(0, length),
    );
    return metadata(JSON.parse(json), id);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    stop();
  }
}

function cached(key: string, id: string) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    const age = Date.now() - saved?.time;
    if (age >= 0 && age < 30 * 24 * hour) {
      const data = metadata(saved.plugin, id);
      if (data) return { data, fresh: age < hour };
    }
  } catch {
    // A mobile WebView may not have persistent storage.
  }
}

export async function fetchMetadata(
  repositories: readonly Repository[],
  onUpdate: (id: string, metadata: RepositoryMetadata) => void,
  { signal, refresh }: { signal?: AbortSignal; refresh?: boolean } = {},
) {
  const pending: (Repository & { key: string })[] = [];
  for (const { id, repository: value } of repositories) {
    if (signal?.aborted) return;
    const repository = repositoryUrl(value);
    if (
      !repository ||
      typeof id !== "string" ||
      id.length > 96 ||
      id.startsWith("inf.") ||
      !/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(id) ||
      id.split(".")[0] !==
        repository.slice(github.length).split("/")[0].toLowerCase()
    )
      continue;
    const key = `inf.market.v1.${id}:${repository}`;
    const saved = cached(key, id);
    if (saved) onUpdate(id, links(saved.data, repository));
    if (!saved?.fresh || refresh) pending.push({ id, repository, key });
  }
  const queue = pending.values();
  async function worker() {
    for (const item of queue) {
      if (signal?.aborted) return;
      const data = await download(item, signal).catch(() => undefined);
      if (!data || signal?.aborted) continue;
      const { id, repository, key } = item;
      try {
        localStorage.setItem(
          key,
          JSON.stringify({
            time: Date.now(),
            plugin: { id, ...data },
          }),
        );
      } catch {
        // Keep displaying the live result even if the quota is exhausted.
      }
      onUpdate(id, links(data, repository));
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(4, pending.length) }, worker),
  );
}
