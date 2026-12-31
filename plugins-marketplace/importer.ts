import {
  artifact,
  type Candidate,
  candidate,
  commitPattern,
  limits,
  object,
  publisher,
  serverManifest,
  sourceRecord,
  text,
  urls,
} from "./model";

export type Fetch = (url: string, options: RequestInit) => Promise<Response>;

async function read(url: string, maxBytes: number, request: Fetch) {
  const response = await request(url, {
    method: "GET",
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(10_000),
    headers: {
      "User-Agent": "inf-marketplace-importer",
      Accept: "application/json, text/plain, */*",
    },
  });
  if (
    !response.ok ||
    response.redirected ||
    (response.url && response.url !== url) ||
    !response.body
  )
    throw Error(`Cannot read pinned metadata (HTTP ${response.status})`);
  if (Number(response.headers.get("content-length")) > maxBytes)
    throw Error("Oversized response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw Error("Oversized response");
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    await reader.cancel();
  }
}

/** Read-only. No git checkout, build tools, package manager or code evaluation. */
export async function inspectRelease(
  input: unknown,
  revision?: string,
  request: Fetch = fetch,
): Promise<Candidate> {
  const source = sourceRecord(input);
  const owner = publisher(source);
  if (revision !== undefined && !commitPattern.test(revision))
    throw Error("Expected a full immutable commit");
  const slug = source.repository.slice("https://github.com/".length);
  const api = async (path: string) =>
    object(
      JSON.parse(
        (
          await read(
            `https://api.github.com/repos/${slug}${path}`,
            limits.api,
            request,
          )
        ).toString("utf8"),
      ),
    );
  const repo = await api("");
  if (
    text(object(repo.owner).login).toLowerCase() !== owner ||
    text(repo.full_name).toLowerCase() !== slug.toLowerCase() ||
    repo.private !== false ||
    repo.archived !== false ||
    repo.disabled === true
  )
    throw Error("Expected the public repository of the stated publisher");

  let commit = revision;
  if (!commit) {
    const release = await api("/releases/latest");
    const tag = text(release.tag_name, 128);
    if (
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(tag) ||
      release.draft !== false ||
      release.prerelease !== false
    )
      throw Error("Invalid stable release tag");
    commit = text((await api(`/commits/${tag}`)).sha, 40);
  }
  const pinned = urls(source, commit);
  const metadata = await read(pinned.manifest, limits.manifest, request);
  const manifest = serverManifest(metadata);
  if (!manifest.id.startsWith(owner + "."))
    throw Error("Publisher does not own namespace");
  const server = await read(pinned.server, limits.server, request);
  const js = new TextDecoder("utf-8", { fatal: true }).decode(server);
  const scan = new Bun.Transpiler({ loader: "js" }).scan(js);
  if (scan.imports.length || !scan.exports.includes("default"))
    throw Error(
      "Expected a self-contained JavaScript module with a default export",
    );
  return candidate({
    source,
    entry: {
      ...manifest,
      name: slug.split("/")[1],
      publisher: owner,
      description: repo.description ?? `Server plugin from ${slug}`,
      source: "community",
      kind: "server",
      repository: source.repository,
      commit,
      artifacts: [
        artifact("manifest", pinned.manifest, metadata),
        artifact("server", pinned.server, server),
      ],
    },
  });
}
