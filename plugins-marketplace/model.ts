import { createHash } from "node:crypto";

export type Source = { repository: string; manifest: string };
export type Artifact = {
  kind: "manifest" | "source" | "server" | "view";
  url: string;
  sha256: string;
  bytes: number;
};
export type Plugin = {
  id: string;
  name: string;
  version: string;
  publisher: string;
  description: string;
  source: "official" | "community";
  kind: "server" | "view";
  repository: string;
  commit: string | null;
  permissions: string[];
  artifacts: Artifact[];
};
export type Index = { schemaVersion: 1; revision: number; plugins: Plugin[] };
export type Candidate = { source: Source; entry: Plugin };

export const limits = {
  manifest: 256 * 1024,
  server: 1024 * 1024,
  api: 512 * 1024,
};
export const commitPattern = /^[a-f0-9]{40}$/;
const versionPattern = /^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/;
const method = /^[a-zA-Z][a-zA-Z0-9_-]*(?:\.[a-zA-Z][a-zA-Z0-9_-]*)*$/;
const serverPermissions = new Set([
  "chats.read",
  "chats.write",
  "messages.read",
  "turns.read",
  "turns.write",
  "db.own",
  "values.own",
]);

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Expected an object");
  return value as Record<string, unknown>;
}

export function only(value: unknown, keys: string[]) {
  const record = object(value);
  for (const key of Object.keys(record)) {
    if (!keys.includes(key)) throw Error(`Unexpected field: ${key}`);
  }
  return record;
}

export function text(value: unknown, max = 256): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value !== value.trim() ||
    /\p{Cc}|\p{Cf}/u.test(value) ||
    value.length > max
  )
    throw Error("Expected a bounded, single-line string");
  return value;
}

export function strings(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 256 ||
    new Set(value).size !== value.length
  )
    throw Error("Expected a list of unique strings");
  return value.map((item) => text(item));
}

export function pluginId(value: unknown) {
  const id = text(value, 96);
  if (!method.test(id) || id.toLowerCase() !== id || !id.includes("."))
    throw Error("Invalid namespaced plugin ID");
  return id;
}

export function version(value: unknown) {
  const v = text(value, 32);
  if (!versionPattern.test(v))
    throw Error("Expected a stable semantic version");
  return v;
}

export function sourceRecord(input: unknown): Source {
  const data = only(input, ["repository", "manifest"]);
  const repository = text(data.repository);
  const match =
    /^https:\/\/github\.com\/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9][a-z0-9._-]{0,99})\/?$/i.exec(
      repository,
    );
  if (
    !match ||
    match[2].toLowerCase().endsWith(".git") ||
    match[2].includes("..")
  )
    throw Error("Expected a GitHub repository URL");
  const manifest =
    data.manifest === undefined ? "plugin.json" : text(data.manifest, 192);
  if (!/^(?:[a-zA-Z0-9_-]+\/)*plugin\.json$/.test(manifest))
    throw Error("Invalid manifest path");
  return {
    repository: `https://github.com/${match[1].toLowerCase()}/${match[2]}`,
    manifest,
  };
}

export function publisher(source: Source) {
  const owner = source.repository.split("/")[3];
  if (owner === "inf" || owner === "inf-codes")
    throw Error("Reserved publisher");
  return owner;
}

export function urls(source: Source, commit: string) {
  if (!commitPattern.test(commit))
    throw Error("Expected a full immutable commit");
  const base = source.repository.replace(
    "https://github.com/",
    "https://raw.githubusercontent.com/",
  );
  const manifest = `${base}/${commit}/${source.manifest}`;
  return { manifest, server: manifest.replace(/plugin\.json$/, "server.js") };
}

export function artifact(
  kind: Artifact["kind"],
  url: string,
  data: Uint8Array,
): Artifact {
  if (!data.length) throw Error("Empty artifact");
  return {
    kind,
    url,
    sha256: createHash("sha256").update(data).digest("hex"),
    bytes: data.length,
  };
}

function permitted(permission: string) {
  if (serverPermissions.has(permission)) return true;
  if (!permission.startsWith("rpc:")) return false;
  const [id, operation, ...rest] = permission.slice(4).split("/");
  return (
    !rest.length &&
    !!id &&
    !!operation &&
    id.length <= 96 &&
    operation.length <= 96 &&
    method.test(id) &&
    method.test(operation)
  );
}

// Runtime manifests are plain data. Community UI, arbitrary imports, native
// processes and secrets are outside the isolated server package contract.
export function serverManifest(bytes: Uint8Array) {
  const json = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  );
  const manifest = only(json, [
    "id",
    "version",
    "entries",
    "permissions",
    "methods",
    "schemas",
    "migrations",
  ]);
  const entries = only(manifest.entries, ["server"]);
  if (entries.server !== "server.js")
    throw Error("Expected isolated server.js without native binaries");
  const methods = strings(manifest.methods);
  if (!methods.length || methods.some((m) => m.length > 96 || !method.test(m)))
    throw Error("Invalid public methods");
  const permissions = strings(manifest.permissions);
  if (!permissions.every(permitted))
    throw Error("Unsupported server permission");
  const id = pluginId(manifest.id);
  if (manifest.schemas !== undefined) {
    for (const [name, value] of Object.entries(object(manifest.schemas))) {
      const schema = only(value, [
        "type",
        "additionalProperties",
        "properties",
        "required",
      ]);
      const properties = object(schema.properties);
      if (
        !methods.includes(name) ||
        schema.type !== "object" ||
        schema.additionalProperties !== false ||
        (schema.required !== undefined &&
          strings(schema.required).some((n) => !Object.hasOwn(properties, n)))
      )
        throw Error("Invalid method schema");
      for (const [key, field] of Object.entries(properties)) {
        const f = only(field, ["type", "enum"]);
        if (
          !/^[a-z][a-zA-Z0-9]*$/.test(key) ||
          ![
            "string",
            "integer",
            "boolean",
            "array",
            "object",
            "number",
          ].includes(text(f.type)) ||
          (f.enum !== undefined &&
            strings(f.enum).length &&
            f.type !== "string")
        )
          throw Error("Invalid argument schema");
      }
    }
  }
  if (manifest.migrations !== undefined) {
    if (
      !Array.isArray(manifest.migrations) ||
      manifest.migrations.some(
        (m, index) =>
          m?.version !== index + 1 ||
          !Array.isArray(m.sql) ||
          !m.sql.length ||
          m.sql.some((s: unknown) => typeof s !== "string" || !s.trim()),
      ) ||
      (manifest.migrations.length && !permissions.includes("db.own"))
    )
      throw Error("Invalid migrations");
  }
  return { id, version: version(manifest.version), permissions };
}

// Revalidate every property when loading a signed review from an untrusted PR.
export function candidate(value: unknown): Candidate {
  const data = only(value, ["source", "entry"]);
  const source = sourceRecord(data.source);
  const owner = publisher(source);
  const p = only(data.entry, [
    "id",
    "name",
    "version",
    "publisher",
    "description",
    "source",
    "kind",
    "repository",
    "commit",
    "permissions",
    "artifacts",
  ]);
  const id = pluginId(p.id);
  if (
    !id.startsWith(owner + ".") ||
    p.publisher !== owner ||
    p.source !== "community" ||
    p.kind !== "server" ||
    p.repository !== source.repository
  )
    throw Error("Publisher or release source mismatch");
  const commit = text(p.commit, 40);
  const pinned = urls(source, commit);
  const parts = p.artifacts;
  if (!Array.isArray(parts) || parts.length !== 2)
    throw Error("Expected two server artifacts");
  const artifacts = (["manifest", "server"] as const).map((kind, index) => {
    const a = only(parts[index], ["kind", "url", "sha256", "bytes"]);
    if (
      a.kind !== kind ||
      a.url !== pinned[kind] ||
      typeof a.bytes !== "number" ||
      !Number.isSafeInteger(a.bytes) ||
      a.bytes < 1 ||
      a.bytes > limits[kind] ||
      !/^[a-f0-9]{64}$/.test(text(a.sha256, 64))
    )
      throw Error("Invalid pinned artifact");
    return { kind, url: pinned[kind], sha256: text(a.sha256), bytes: a.bytes };
  });
  const permissions = strings(p.permissions);
  if (!permissions.every(permitted))
    throw Error("Unsupported server permission");
  return {
    source,
    entry: {
      id,
      name: text(p.name, 100),
      version: version(p.version),
      publisher: owner,
      description: text(p.description, 512),
      source: "community",
      kind: "server",
      repository: source.repository,
      commit,
      permissions,
      artifacts,
    },
  };
}
