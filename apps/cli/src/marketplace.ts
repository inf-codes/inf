import {
  isObject,
  type Listing,
  parseEntry,
} from "@inf.codes/plugin-sdk/catalog";
import {
  community,
  communityRepo,
  newerVersion,
} from "@inf.codes/plugin-sdk/community";
import type { createClient, Json } from "@inf.codes/plugin-sdk/rpc";
import { buildPackage } from "./build";
import {
  idPattern,
  type Offer,
  official,
  type Registry,
} from "./marketplace-registry";

type Call = ReturnType<typeof createClient>["call"];
type Row = Pick<Offer, "id" | "title" | "version" | "source"> &
  Partial<Omit<Listing, "marketplace" | "source">> & {
    marketplace: string | null;
    status: string;
    required: boolean;
    availableVersion?: string;
  };

function origin(name: string, offer: Offer) {
  return name === community ? communityRepo(offer.source) : offer.source;
}

function search(row: Row, query: string) {
  const text = [
    row.id,
    row.marketplace,
    row.source,
    row.title,
    row.description,
    row.category,
    ...(row.tags ?? []),
    ...Object.values(row.locales ?? {}).flatMap((t) => [
      t.title,
      t.description,
      t.category,
      ...t.tags,
    ]),
  ]
    .join(" ")
    .toLowerCase();
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

function select(rows: Row[], spec: string) {
  const [id, marketplace, extra] = spec.split("@");
  if (!idPattern.test(id) || marketplace === "" || extra !== undefined)
    throw new Error("Expected a plugin ID or id@marketplace");
  const matches = rows.filter(
    (row) =>
      row.id === id &&
      (marketplace === undefined || row.marketplace === marketplace),
  );
  if (!matches.length)
    throw new Error("Plugin not found in an enabled marketplace");
  if (matches.length > 1 && matches[0].status === "pending-approval")
    throw new Error("Multiple sources for this ID. Specify id@marketplace");
  return matches[0];
}

function permissions(offer: Offer, manifest: Json) {
  if (
    !isObject(manifest) ||
    manifest.api !== 1 ||
    manifest.id !== offer.id ||
    manifest.version !== offer.version ||
    manifest.title !== offer.title
  ) {
    throw new Error("Package metadata does not match the marketplace");
  }
  const methods = manifest.methods ?? [];
  const calls = manifest.calls ?? [];
  if (
    !Array.isArray(methods) ||
    !Array.isArray(calls) ||
    ![...methods, ...calls].every((item) => typeof item === "string")
  ) {
    throw new Error("Invalid plugin permissions");
  }
  return JSON.stringify({
    id: offer.id,
    version: offer.version,
    source: offer.source,
    sha256: offer.sha256,
    methods,
    calls,
    slot: manifest.slot ?? null,
    settings: manifest.settings ?? [],
  });
}

async function approve(
  registry: Registry,
  call: Call,
  marketplace: string,
  source: string,
  offer: Offer,
  yes: boolean,
) {
  const pkg = await registry.package(offer, source);
  const details = permissions(offer, pkg.manifest);
  const warning =
    marketplace === community
      ? "We don't audit third-party plugins for safety. Only install plugins from developers you trust.\n"
      : "";
  const notice = `${warning}Trust plugin code from ${marketplace} on all paired devices? ${details}`;
  if (!yes)
    throw new Error(
      `${notice}\nReview permissions and pass --yes to trust this source.`,
    );
  console.error(
    `Approving code from ${marketplace} on all paired devices: ${details}`,
  );
  const bundle =
    pkg.directory !== undefined
      ? await buildPackage(pkg.directory)
      : pkg.bundle;
  if (permissions(offer, bundle.manifest) !== details)
    throw new Error("Plugin permissions changed while building");
  const listing = {
    marketplace,
    source: origin(marketplace, offer),
    description: offer.description,
    category: offer.category,
    tags: offer.tags,
  };
  // Only the local authenticated RPC can approve a source. The group may
  // activate the approved bundle separately through plugins.install.
  await call("plugins", "import", { bundle, listing });
}

export async function pluginCommand(
  registry: Registry,
  call: Call,
  method: string,
  input: string | undefined,
  options: { target?: string; yes?: boolean },
) {
  const approved = await call("plugins", "list", null, options.target);
  if (!isObject(approved)) throw new Error("Invalid plugin catalog");
  const saved = new Map(
    registry.saved().map((record) => [record.name, record]),
  );
  const rows: Row[] = [];
  const current = new Map<string, Row>();
  for (const [id, raw] of Object.entries(approved)) {
    const entry = parseEntry(id, raw);
    if (!entry) throw new Error("Invalid plugin record");
    const { manifest, listing, status, required, digest } = entry;
    const row = {
      ...manifest,
      status,
      required,
      digest,
      marketplace: null,
      source: "local",
      ...listing,
    };
    current.set(manifest.id, row);
    if (!listing || saved.get(listing.marketplace)?.enabled !== false)
      rows.push(row);
  }
  for (const { name, plugins, enabled } of saved.values()) {
    if (!enabled) continue;
    for (const offer of plugins) {
      const owner = current.get(offer.id);
      if (owner?.marketplace === name && owner.source === origin(name, offer)) {
        if (
          name === community
            ? newerVersion(offer.version, owner.version)
            : owner.version !== offer.version
        )
          owner.availableVersion = offer.version;
        continue;
      }
      rows.push({
        ...offer,
        marketplace: name,
        required: false,
        status: owner ? "id-in-use" : "pending-approval",
      });
    }
  }

  if (method === "search")
    return rows.filter((row) => search(row, input ?? ""));
  if (!input) throw new Error("Missing plugin ID");
  const row = select(rows, input);
  if (method === "info") return row;
  if (method !== "install") throw new Error("Unsupported marketplace action");
  if (row.required) throw new Error("Protected plugin");
  if (row.status === "id-in-use")
    throw new Error("Plugin ID in use by another source");

  const { id, marketplace } = row;
  const market = marketplace && saved.get(marketplace);
  if (market && (row.status === "pending-approval" || input.includes("@"))) {
    if (options.target)
      throw new Error("Trust marketplace packages locally without --target");
    const offer = market.plugins.find(
      (item) =>
        item.id === id &&
        (row.status === "pending-approval"
          ? item.source
          : origin(market.name, item)) === row.source,
    );
    if (!offer) throw new Error("Plugin source is no longer listed");
    if (
      market.name === community &&
      row.status !== "pending-approval" &&
      !row.availableVersion
    )
      throw new Error(
        "No newer community version. Use the plugin ID without @inf-community to activate the approved package.",
      );
    await approve(
      registry,
      call,
      market.name,
      market.source,
      offer,
      options.yes ?? false,
    );
  } else if (marketplace === official && row.source !== `builtin:${id}`) {
    throw new Error("Invalid official plugin source");
  }
  return call("plugins", "install", { id }, options.target);
}
