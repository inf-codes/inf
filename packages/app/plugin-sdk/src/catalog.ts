import type { Json, NetworkView } from "./state";

export type SettingsPage = {
  id: string;
  title: { ru: string; en: string };
};

interface Manifest {
  id: string;
  title: string;
  api: number;
  version: string;
  slot: string | null;
  methods: string[];
  calls: string[];
  settings?: SettingsPage[];
}

interface StoreText {
  description: string;
  category: string;
  tags: string[];
}

export interface Listing extends StoreText {
  source: string;
  marketplace: string;
  locales?: Record<string, StoreText & { title: string }>;
}

export interface Entry {
  manifest: Manifest;
  listing?: Listing;
  status: "available" | "enabled" | "disabled";
  required: boolean;
  digest: string | null;
  revision: number;
  writer: string;
}

export interface Installation extends Entry {
  sources: string[];
}

export function isObject(
  value: Json | undefined,
): value is Record<string, Json> {
  return typeof value === "object" && !!value && !Array.isArray(value);
}

function validText(value: Json | undefined) {
  return (
    isObject(value) &&
    typeof value.description === "string" &&
    typeof value.category === "string" &&
    Array.isArray(value.tags) &&
    value.tags.every((tag) => typeof tag === "string")
  );
}

function validListing(value: Json) {
  if (
    !isObject(value) ||
    typeof value.source !== "string" ||
    typeof value.marketplace !== "string" ||
    !validText(value)
  )
    return false;
  return (
    value.locales === undefined ||
    (isObject(value.locales) &&
      Object.values(value.locales).every(
        (item) =>
          isObject(item) && typeof item.title === "string" && validText(item),
      ))
  );
}

function validSettings(pages: Json) {
  if (!Array.isArray(pages) || pages.length > 12) return false;
  const ids = new Set<string>();
  for (const page of pages) {
    if (
      !isObject(page) ||
      typeof page.id !== "string" ||
      !/^[a-z][a-z0-9-]{0,63}$/.test(page.id) ||
      ids.has(page.id) ||
      !isObject(page.title) ||
      typeof page.title.ru !== "string" ||
      typeof page.title.en !== "string" ||
      !page.title.ru.trim() ||
      !page.title.en.trim()
    )
      return false;
    ids.add(page.id);
  }
  return true;
}

export function parseEntry(id: string, value: Json): Entry | null {
  if (!isObject(value) || !isObject(value.manifest)) return null;
  const m = value.manifest;
  if (
    m.id !== id ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(id) ||
    m.api !== 1 ||
    typeof m.title !== "string" ||
    typeof m.version !== "string" ||
    (m.settings !== undefined && !validSettings(m.settings)) ||
    (m.slot !== null && typeof m.slot !== "string") ||
    !Array.isArray(m.methods) ||
    !Array.isArray(m.calls) ||
    !m.methods.every((v) => typeof v === "string") ||
    !m.calls.every((v) => typeof v === "string") ||
    typeof value.required !== "boolean" ||
    typeof value.writer !== "string" ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 0 ||
    (value.listing !== undefined && !validListing(value.listing)) ||
    (value.status !== "available" &&
      value.status !== "disabled" &&
      value.status !== "enabled") ||
    !(
      value.digest === null ||
      (typeof value.digest === "string" && /^[a-f0-9]{64}$/.test(value.digest))
    )
  )
    return null;
  return value as unknown as Entry;
}

// Use the same deterministic order as the server. Seeing the new record on
// just one live machine is sufficient to activate the plugin immediately.
export function mergeCatalog(view: NetworkView) {
  const catalog = new Map<string, Installation>();
  for (const [node, state] of Object.entries(view.nodes)) {
    const data = state.snapshot?.plugins.plugins;
    if (!isObject(data)) continue;
    for (const [id, raw] of Object.entries(data)) {
      const current = catalog.get(id);
      const next = parseEntry(id, raw);
      if (!next) continue;

      if (
        !current ||
        next.revision > current.revision ||
        (next.revision === current.revision && next.writer > current.writer)
      ) {
        catalog.set(id, { ...next, sources: state.online ? [node] : [] });
      } else if (
        state.online &&
        current.revision === next.revision &&
        current.writer === next.writer &&
        current.digest === next.digest &&
        current.status === next.status
      ) {
        if (node === view.local) current.sources.unshift(node);
        else current.sources.push(node);
      }
    }
  }
  return catalog;
}
