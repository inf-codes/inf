import type { Dispatch, Installation } from "@inf.codes/plugin-sdk";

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

export function search(
  entries: Iterable<Installation>,
  language: string,
  query: string,
  installedOnly: boolean,
) {
  const terms = normalize(query).trim().split(/\s+/);
  const results = [];
  for (const entry of entries) {
    if (installedOnly && entry.status === "available") continue;
    const { listing, manifest } = entry;
    const info = metadata(entry, language);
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
  return results.sort(
    (a, b) =>
      Number(a.entry.required) - Number(b.entry.required) ||
      a.title.localeCompare(b.title, language) ||
      a.entry.manifest.id.localeCompare(b.entry.manifest.id),
  );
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
  if (entry.required) return "protected";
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
