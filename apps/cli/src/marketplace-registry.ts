import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { Json } from "@inf.codes/plugin-sdk/rpc";

export const official = "inf.codes";
export const idPattern = /^[a-z][a-z0-9-]{0,63}$/;
const namePattern = /^[a-z][a-z0-9._-]{0,63}$/;
const catalogLimit = 1024 * 1024;
const packageLimit = 512 * 1024;
const pathPrefix = "path:";

export interface Offer {
  id: string;
  title: string;
  version: string;
  description: string;
  category: string;
  tags: string[];
  source: string;
  sha256?: string;
}

interface Catalog {
  name: string;
  plugins: Offer[];
}

interface Saved {
  name: string;
  source: string;
  refreshedAt: string;
  enabled: number;
  plugins: string;
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

function check(test: unknown, message: string): asserts test {
  if (!test) throw new Error(message);
}

function validText(value: unknown, maxBytes: number): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Buffer.byteLength(value) <= maxBytes &&
    !/\p{Cc}/u.test(value)
  );
}

// URLs are later shown to other devices. Never persist embedded credentials.
function https(source: string) {
  check(
    source.startsWith("https://") && !/\p{Cc}/u.test(source),
    "Expected path: or https:// source",
  );
  const url = new URL(source);
  check(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.href.includes("?") &&
      !url.href.includes("#"),
    "Use a public HTTPS URL without credentials, query or fragment",
  );
}

function subdirectory(source: string) {
  const path = source.slice(pathPrefix.length);
  const segments = path.split("/");
  check(
    path &&
      !isAbsolute(path) &&
      !path.includes("\\") &&
      !path.includes(":") &&
      segments.every((part) => part && part !== "..") &&
      segments.some((part) => part !== "."),
    "A local plugin must be in a subdirectory of its marketplace",
  );
  return path;
}

async function inside(directory: string, path: string) {
  const resolved = await realpath(join(directory, path));
  const child = relative(directory, resolved);
  check(
    child &&
      !isAbsolute(child) &&
      child !== ".." &&
      !child.startsWith(`..${sep}`),
    "Path escapes its source directory",
  );
  return resolved;
}

async function readFile(directory: string, filename: string): Promise<Json> {
  const path = await inside(directory, filename);
  const info = await stat(path);
  check(
    info.isFile() && info.size <= catalogLimit,
    "Invalid manifest file or size",
  );
  return Bun.file(path).json();
}

export async function download(
  source: string,
  limit: number,
  fetcher: Fetcher,
) {
  https(source);
  const response = await fetcher(source, {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(15_000),
  });
  check(
    response.ok && response.body,
    `HTTP ${response.status} while reading marketplace`,
  );
  const bytes = new Uint8Array(limit);
  let length = 0;
  for await (const chunk of response.body) {
    check(length + chunk.length <= limit, "Marketplace file too large");
    bytes.set(chunk, length);
    length += chunk.length;
  }
  return bytes.subarray(0, length);
}

function decode(bytes: Uint8Array): Json {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

function validateCatalog(data: Json, local: boolean): Catalog {
  check(
    isObject(data) &&
      typeof data.name === "string" &&
      namePattern.test(data.name) &&
      data.name !== official &&
      Array.isArray(data.plugins),
    "Invalid or reserved marketplace name or missing plugins",
  );
  const ids = new Set<string>();
  const plugins = data.plugins.map((entry) => {
    check(
      isObject(entry) &&
        typeof entry.id === "string" &&
        idPattern.test(entry.id) &&
        !ids.has(entry.id) &&
        validText(entry.title, 120) &&
        validText(entry.description, 1024) &&
        validText(entry.category, 120) &&
        validText(entry.version, 48) &&
        validText(entry.source, 512) &&
        Array.isArray(entry.tags) &&
        entry.tags.length <= 24 &&
        entry.tags.every((tag) => validText(tag, 64)),
      "Invalid or duplicate marketplace entry",
    );
    ids.add(entry.id);
    const { id, title, version, description, category, source, tags, sha256 } =
      entry;
    if (source.startsWith(pathPrefix)) {
      check(
        local && sha256 === undefined,
        "path: packages require a local marketplace without sha256",
      );
      subdirectory(source);
    } else {
      https(source);
      check(
        typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256),
        "HTTPS bundles require a lowercase sha256",
      );
    }
    const offer = { id, title, version, description, category, source, tags };
    return typeof sha256 === "string" ? { ...offer, sha256 } : offer;
  });
  return { name: data.name, plugins };
}

export class Registry implements Disposable {
  private readonly db: Database;
  constructor(
    home: string,
    private readonly fetcher: Fetcher = fetch,
  ) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    this.db = new Database(join(home, "marketplaces.sqlite3"), {
      create: true,
      strict: true,
    });
    this.db.exec(`PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = PERSIST;
      CREATE TABLE IF NOT EXISTS marketplaces (
        name TEXT PRIMARY KEY, source TEXT UNIQUE NOT NULL, enabled INTEGER NOT NULL,
        refreshedAt TEXT NOT NULL, plugins TEXT NOT NULL
      )`);
  }

  [Symbol.dispose]() {
    this.db.close();
  }

  private async read(source: string) {
    const local = source.startsWith(pathPrefix);
    const data = local
      ? await readFile(source.slice(pathPrefix.length), "marketplace.json")
      : decode(await download(source, catalogLimit, this.fetcher));
    return validateCatalog(data, local);
  }

  saved() {
    return this.db
      .query<Saved, []>("SELECT * FROM marketplaces ORDER BY name")
      .all()
      .map(({ plugins, enabled, ...record }) => ({
        ...record,
        enabled: Boolean(enabled),
        plugins: JSON.parse(plugins) as Offer[],
      }));
  }

  async command(method: string, input?: string) {
    if (method === "add" && input) {
      check(input !== pathPrefix, "Expected path:<directory>");
      const source = input.startsWith(pathPrefix)
        ? pathPrefix + (await realpath(input.slice(pathPrefix.length)))
        : input;
      const { name, plugins } = await this.read(source);
      const added = this.db.run(
        "INSERT INTO marketplaces VALUES (?, ?, 1, ?, ?) ON CONFLICT DO NOTHING",
        [name, source, new Date().toISOString(), JSON.stringify(plugins)],
      );
      check(added.changes, "Marketplace name or source already registered");
    } else if (method === "list" && !input) {
      // The bundled marketplace exists even before the first local server starts.
    } else {
      check(
        input !== official,
        "The official marketplace is managed by inf.codes",
      );
      const saved = this.saved();
      const match = saved.find((record) => record.name === input);
      check(
        (!input && method === "refresh") || match,
        "Unknown or missing marketplace",
      );
      if (match && (method === "remove" || method === "disable")) {
        this.db.run(
          method === "remove"
            ? "DELETE FROM marketplaces WHERE name = ?"
            : "UPDATE marketplaces SET enabled = 0 WHERE name = ?",
          [match.name],
        );
      } else if (method === "refresh" || method === "enable") {
        const selected = match
          ? [match]
          : saved.filter((record) => record.enabled);
        const failures: string[] = [];
        for (const record of selected) {
          check(
            method === "enable" || record.enabled,
            "Marketplace is disabled",
          );
          try {
            const { name, plugins } = await this.read(record.source);
            check(name === record.name, "Marketplace changed its name");
            const updated = this.db.run(
              "UPDATE marketplaces SET enabled = 1, refreshedAt = ?, plugins = ? WHERE name = ? AND source = ? AND enabled = ? AND refreshedAt = ?",
              [
                new Date().toISOString(),
                JSON.stringify(plugins),
                name,
                record.source,
                Number(record.enabled),
                record.refreshedAt,
              ],
            );
            check(updated.changes, "Marketplace changed during refresh");
          } catch (reason) {
            failures.push(
              `${record.name}: ${reason instanceof Error ? reason.message : "Refresh failed"}`,
            );
          }
        }
        if (failures.length) throw new Error(failures.join("\n"));
      } else {
        throw new Error(
          "Expected marketplace list/add/refresh/enable/disable/remove",
        );
      }
    }
    return [
      { name: official, source: "builtin:inf.codes", enabled: true },
      ...this.saved().map(({ plugins, ...entry }) => ({
        ...entry,
        count: plugins.length,
      })),
    ];
  }

  // Only install reads package bytes. Browsing and refreshing never compile code.
  async package(offer: Offer, marketplaceSource: string) {
    if (offer.source.startsWith(pathPrefix)) {
      check(
        marketplaceSource.startsWith(pathPrefix),
        "Local package requires a local marketplace",
      );
      const directory = await inside(
        marketplaceSource.slice(pathPrefix.length),
        subdirectory(offer.source),
      );
      const manifest = await readFile(directory, "inf.codes.plugin.json");
      return { manifest, directory };
    }
    const bytes = await download(offer.source, packageLimit, this.fetcher);
    const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    check(digest === offer.sha256, "Marketplace package SHA-256 mismatch");
    const bundle = decode(bytes);
    check(
      isObject(bundle) &&
        isObject(bundle.manifest) &&
        (typeof bundle.app === "string" || typeof bundle.server === "string"),
      "Expected a compiled JSON bundle",
    );
    return { manifest: bundle.manifest, bundle };
  }
}
