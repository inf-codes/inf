import type { Dispatch, Installation } from "@inf.codes/plugin-sdk";
import type { Listing } from "@inf.codes/plugin-sdk/catalog";
import {
  type CommunityPlugin,
  community,
  communityRepo,
  newerVersion,
} from "@inf.codes/plugin-sdk/community";
import { official } from "../index";

const builtins = new Set(official.map(({ manifest }) => manifest.id));

// An unreviewed listing has no runtime manifest, digest, RPC targets or
// permissions. Only installed / previously approved entries can be dispatched.
export type CatalogEntry =
  | (Installation & { offer?: CommunityPlugin })
  | {
      manifest: Pick<Installation["manifest"], "id" | "title" | "version">;
      listing: Listing;
      status: "available";
      required: false;
      offer: CommunityPlugin;
    };

export function withCommunity(
  installed: ReadonlyMap<string, Installation>,
  offers: readonly CommunityPlugin[],
) {
  const entries = new Map<string, CatalogEntry>(installed);
  for (const offer of offers) {
    const { id, title, version, description, category, tags } = offer;
    const source = communityRepo(offer.source);
    const current = installed.get(id);
    if (builtins.has(id)) continue;
    if (current) {
      if (
        current.listing?.marketplace === community &&
        current.listing.source === source &&
        (version === current.manifest.version ||
          newerVersion(version, current.manifest.version))
      )
        entries.set(id, { ...current, offer });
      continue;
    }
    entries.set(id, {
      manifest: { id, title, version },
      listing: { marketplace: community, source, description, category, tags },
      required: false,
      status: "available",
      offer,
    });
  }
  return entries;
}

export function isBuiltin(entry: CatalogEntry) {
  return (
    "digest" in entry &&
    entry.digest === null &&
    builtins.has(entry.manifest.id)
  );
}

// Match author-supplied categories to the built-in translations without
// changing the original listing or the package approval record.
const labels = new Map<string, { ru: string; en: string }>();
for (const { listing } of official) {
  if (!listing) continue;
  const names = {
    ru: listing.category,
    en: listing.locales?.en?.category ?? listing.category,
  };
  for (const name of Object.values(names)) labels.set(normalize(name), names);
}

export function repository(entry: CatalogEntry) {
  const { listing, offer } = entry;
  if (isBuiltin(entry))
    return {
      owner: "inf.codes",
      url: "https://github.com/inf-codes/inf",
      code: `https://github.com/inf-codes/inf/tree/main/plugins/${entry.manifest.id}`,
    };
  if (listing?.marketplace !== community) return;
  const url = listing.source;
  const match =
    /^https:\/\/github\.com\/([a-zA-Z0-9][a-zA-Z0-9-]{0,38})\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/.exec(
      url,
    );
  if (!match) return;
  const commit = offer?.source.split("/")[5];
  return { owner: match[1], url, code: commit ? `${url}/tree/${commit}` : url };
}

export function metadata(entry: CatalogEntry, language: string) {
  const { listing, manifest } = entry;
  const translation = listing?.locales?.[language.split("-")[0]];
  const category = translation?.category ?? listing?.category;
  const names = category ? labels.get(normalize(category.trim())) : undefined;
  return {
    title: translation?.title ?? manifest.title,
    description: translation?.description ?? listing?.description,
    category: names?.[language.startsWith("ru") ? "ru" : "en"] ?? category,
    tags: translation?.tags ?? listing?.tags ?? [],
  };
}

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replaceAll("ё", "е");
}

export type Result = ReturnType<typeof metadata> & { entry: CatalogEntry };
export const sorting = [
  "default",
  "ascending",
  "descending",
  "status",
] as const;
export type Sort = (typeof sorting)[number];
const statusOrder = { enabled: 0, disabled: 1, available: 2 };

export function search(
  entries: Iterable<CatalogEntry>,
  language: string,
  query: string,
  installedOnly: boolean,
  {
    category,
    sort = "default",
    uncategorized,
  }: { category?: string; sort?: Sort; uncategorized?: string } = {},
) {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  const results: Result[] = [];
  for (const entry of entries) {
    if (installedOnly && entry.status === "available") continue;
    const { listing, manifest } = entry;
    const info = metadata(entry, language);
    info.category ??= uncategorized;
    if (category && info.category !== category) continue;
    if (!terms.length) {
      results.push({ entry, ...info });
      continue;
    }
    const fields = normalize(
      [
        manifest.id,
        manifest.title,
        listing?.source,
        listing?.marketplace,
        listing?.description,
        listing?.category,
        info.category,
        ...(listing?.tags ?? []),
        ...Object.values(listing?.locales ?? {}).flatMap((text) => [
          text.title,
          text.description,
          text.category,
          ...text.tags,
        ]),
      ].join(" "),
    );
    if (terms.every((term) => fields.includes(term))) {
      results.push({ entry, ...info });
    }
  }
  const byName = new Intl.Collator(language, { numeric: true });
  return results.sort((a, b) => {
    if (sort === "default" && a.entry.required !== b.entry.required)
      return Number(a.entry.required) - Number(b.entry.required);
    if (sort === "status" && a.entry.status !== b.entry.status)
      return statusOrder[a.entry.status] - statusOrder[b.entry.status];
    return (
      byName.compare(a.title, b.title) * (sort === "descending" ? -1 : 1) ||
      a.entry.manifest.id.localeCompare(b.entry.manifest.id)
    );
  });
}

// Use exactly the same category names and order as the filter menu.
export function sortedCategories(
  categories: Iterable<string>,
  language: string,
) {
  return Array.from(new Set(categories)).sort((a, b) =>
    a.localeCompare(b, language),
  );
}

export function sections(results: Result[], language: string) {
  const groups = new Map<string, Result[]>();
  for (const result of results) {
    const name = result.category ?? "";
    const rows = groups.get(name);
    if (rows) rows.push(result);
    else groups.set(name, [result]);
  }
  return sortedCategories(groups.keys(), language).map((category) => ({
    category,
    results: groups.get(category) ?? [],
  }));
}

export const actions = {
  available: "install",
  disabled: "enable",
  enabled: "disable",
} as const;

export type Operation = (typeof actions)[keyof typeof actions] | "uninstall";

export async function changePlugin(
  dispatch: Dispatch,
  entry: Installation,
  action: Operation,
) {
  if (entry.required || (action === "uninstall" && isBuiltin(entry)))
    return "protected";
  if (
    action !== actions[entry.status] &&
    !(action === "uninstall" && entry.status !== "available")
  ) {
    return "unavailable";
  }
  // Only hosts with the winning revision are eligible. A lost response must
  // never cause an automatic retry on the next host.
  const target = entry.sources[0];
  if (!target) return "offline";
  try {
    await dispatch(target, {
      plugin: "plugins",
      action,
      payload: { id: entry.manifest.id },
    });
    return null;
  } catch (reason) {
    switch (reason) {
      case "outcome_unknown":
      case "offline":
      case "protected":
      case "unavailable":
      case "busy":
        return reason;
      default:
        return "failed";
    }
  }
}
