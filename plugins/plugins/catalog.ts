import type { Dispatch, Installation } from "@inf.codes/plugin-sdk";
import { official } from "../index";

const builtins = new Set(official.map(({ manifest }) => manifest.id));

export function isBuiltin(entry: Installation) {
  return entry.digest === null && builtins.has(entry.manifest.id);
}

export function metadata(entry: Installation, language: string) {
  const { listing, manifest } = entry;
  const translation = listing?.locales?.[language.split("-")[0]];
  return {
    title: translation?.title ?? manifest.title,
    description: translation?.description ?? listing?.description,
    category: translation?.category ?? listing?.category,
    tags: translation?.tags ?? listing?.tags ?? [],
  };
}

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replaceAll("ё", "е");
}

export type Result = ReturnType<typeof metadata> & { entry: Installation };
export const sorting = [
  "default",
  "ascending",
  "descending",
  "status",
] as const;
export type Sort = (typeof sorting)[number];
const statusOrder = { enabled: 0, disabled: 1, available: 2 };

export function search(
  entries: Iterable<Installation>,
  language: string,
  query: string,
  installedOnly: boolean,
  { category, sort = "default" }: { category?: string; sort?: Sort } = {},
) {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  const results: Result[] = [];
  for (const entry of entries) {
    if (installedOnly && entry.status === "available") continue;
    const { listing, manifest } = entry;
    const info = metadata(entry, language);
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

// Keep the main tools together, regardless of the interface language.
const tools = new Set([
  "ask-user-question",
  "automations",
  "browser",
  "chat-list",
  "chat-title-generation",
  "composer-predictions",
  "computer-use",
  "concurrency-limit",
  "devices",
  "inf-control",
  "inline-vis",
  "latex",
  "memory",
  "projects",
  "providers",
  "push-notifications",
  "secrets",
  "storage",
  "terminal",
  "voice",
  "worktrees",
]);

export function sections(results: Result[]) {
  const groups = {
    tools: [] as Result[],
    extensions: [] as Result[],
    components: [] as Result[],
    development: [] as Result[],
  };
  for (const result of results) {
    const { entry } = result;
    if (!isBuiltin(entry)) groups.extensions.push(result);
    else if (
      entry.manifest.id === "slot-catalog" ||
      entry.manifest.id === "slot-overlay"
    )
      groups.development.push(result);
    else if (tools.has(entry.manifest.id)) groups.tools.push(result);
    else groups.components.push(result);
  }
  return groups;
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
