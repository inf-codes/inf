import { createPublicKey, verify } from "node:crypto";
import { join } from "node:path";
import { signPayload } from "./publisher";

export const folder = "plugins-marketplace/official";
export const published = join(import.meta.dir, "../..", folder);
export const pinned = join(import.meta.dir, "publisher.pub");
const format = "inf.codes.plugins.v1";
const limit = 16 * 1024 * 1024;
type Manifest = {
  id: string;
  version: string;
  unified?: boolean;
  binaries?: unknown;
  queuePolicy?: unknown;
  migrations?: unknown[];
};
export type Catalog = {
  required: string[];
  minimum?: Record<string, string>;
  views: string[];
  servers: { manifest: Manifest; source: string }[];
};

export function digest(data: string) {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

export async function verifier(keyPath = pinned) {
  const key = createPublicKey({
    key: Buffer.from((await Bun.file(keyPath).text()).trim(), "base64"),
    format: "der",
    type: "spki",
  });
  return (envelope: string): string => {
    const { payload, signature } = JSON.parse(envelope);
    if (
      typeof payload !== "string" ||
      !verify(
        "sha256",
        Buffer.from(payload),
        { key, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64"),
      )
    )
      throw Error("Signature does not match the pinned publisher");
    return payload;
  };
}

export function readIndex(
  text: string,
  authenticate: (file: string) => string,
) {
  const index = JSON.parse(authenticate(text));
  const { revision, size, sha256 } = index;
  if (
    index.format !== format ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > limit ||
    !/^[a-f0-9]{64}$/.test(sha256)
  )
    throw Error("Invalid distribution index");
  return {
    revision: revision as number,
    size: size as number,
    sha256: sha256 as string,
  };
}

export function decodeView(
  file: string,
  authenticate: (file: string) => string,
) {
  const combined = JSON.parse(file);
  const payload = authenticate(combined.view ?? file);
  const { manifest, serverDigest } = JSON.parse(payload);
  const server: string | undefined = combined.server;
  const backend: Manifest | undefined = server && JSON.parse(server).manifest;
  if (
    server !== undefined
      ? !manifest.unified ||
        !backend ||
        backend.id !== manifest.id ||
        backend.version !== manifest.version ||
        digest(server) !== serverDigest
      : serverDigest !== undefined || manifest.unified !== undefined
  )
    throw Error(`Invalid server pairing for ${manifest.id}`);
  return { manifest: manifest as Manifest, payload, backend, server, file };
}

export async function readFeed(dir: string, keyPath = pinned) {
  const authenticate = await verifier(keyPath);
  const index = await Bun.file(join(dir, "index.json")).text();
  const { revision, size, sha256 } = readIndex(index, authenticate);
  const body = await Bun.file(join(dir, `${sha256}.json`)).text();
  if (Buffer.byteLength(body) !== size || digest(body) !== sha256)
    throw Error("Distribution does not match the signed index");
  const catalog: Catalog = JSON.parse(body);
  const views = catalog.views.map((file) => decodeView(file, authenticate));
  return { index, body, revision, sha256, catalog, views };
}

export async function writeFeed(
  revision: number,
  output: string,
  catalog: Catalog,
) {
  if (!Number.isSafeInteger(revision) || revision < 1)
    throw Error("Expected a positive integer revision");
  const body = JSON.stringify(catalog);
  const size = Buffer.byteLength(body);
  if (size > limit) throw Error("Official distribution too large");
  const sha256 = digest(body);
  const index = await signPayload(
    JSON.stringify({ format, revision, sha256, size }),
  );
  const pointer = join(output, "index.json");
  if (await Bun.file(pointer).exists()) {
    const current = JSON.parse((await Bun.file(pointer).json()).payload);
    if (current.revision >= revision)
      throw Error("Increase the catalog revision");
  }
  await Bun.write(join(output, `${sha256}.json`), body);
  await Bun.write(pointer, index);
  console.log(
    `Signed ${catalog.views.length + catalog.servers.length} official plugins at revision ${revision} in ${output}`,
  );
}
