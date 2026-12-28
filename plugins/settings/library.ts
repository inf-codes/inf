import {
  type Dispatch,
  isObject,
  type Json,
  type NetworkView,
} from "@inf.codes/plugin-sdk";
import { type NamedTheme, roles, validTheme } from "./palette";

export type Entry = {
  revision: number;
  writer: string;
  theme: NamedTheme | null;
};

export type Saved = Entry & { id: string; theme: NamedTheme };
export type Library = {
  scope: string;
  entries: Map<string, Entry>;
  targets: Map<string, string>;
  target?: string;
};

export function sameTheme(a: NamedTheme | null, b: NamedTheme | null) {
  if (!a || !b) return a === b;
  return (
    a.name === b.name &&
    roles.every(
      (role) => a.colors[role].toLowerCase() === b.colors[role].toLowerCase(),
    )
  );
}

function validEntry(value: Json, id: string): value is Entry {
  return (
    /^[a-f0-9]{32}$/.test(id) &&
    isObject(value) &&
    Object.keys(value).length === 3 &&
    typeof value.revision === "number" &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 1 &&
    typeof value.writer === "string" &&
    /^[a-z][a-z0-9-]{0,31}$/.test(value.writer) &&
    (value.theme === null || validTheme(value.theme))
  );
}

export function compare(a: Entry, b: Entry) {
  return (
    Number(!a.theme) - Number(!b.theme) ||
    a.revision - b.revision ||
    (a.writer === b.writer ? 0 : a.writer > b.writer ? 1 : -1)
  );
}

export function readLibrary(view: NetworkView): Library {
  const result: Library = { scope: "", entries: new Map(), targets: new Map() };
  const ids = Object.keys(view.nodes).sort();
  if (view.local) ids.unshift(view.local);
  for (const id of new Set(ids)) {
    const node = view.nodes[id];
    const data = node?.snapshot?.plugins.settings;
    if (
      !isObject(data) ||
      typeof data.scope !== "string" ||
      !/^[a-f0-9]{64}$/.test(data.scope) ||
      !isObject(data.themes)
    )
      continue;
    result.scope ||= data.scope;
    if (result.scope !== data.scope) continue;
    if (node.online) result.target ??= id;
    for (const [key, entry] of Object.entries(data.themes)) {
      if (!validEntry(entry, key)) continue;
      const old = result.entries.get(key);
      const order = old ? compare(entry, old) : 1;
      if (order < 0) continue;
      if (order > 0) {
        result.entries.set(key, entry);
        result.targets.delete(key);
      }
      if (node.online && !result.targets.has(key)) result.targets.set(key, id);
    }
  }
  return result;
}

export function namedThemes({ entries }: Library): Saved[] {
  return Array.from(entries)
    .flatMap(([id, entry]) =>
      entry.theme ? [{ ...entry, theme: entry.theme, id }] : [],
    )
    .sort(
      (a, b) =>
        a.theme.name.localeCompare(b.theme.name) || a.id.localeCompare(b.id),
    );
}

export async function changeTheme(
  dispatch: Dispatch,
  library: Library,
  theme: NamedTheme | null,
  base?: Saved,
) {
  const target = base ? library.targets.get(base.id) : library.target;
  const current = base && library.entries.get(base.id);
  if (base && (!current || compare(base, current))) throw "conflict";
  if (!target) throw "offline";
  if (theme && !validTheme(theme)) throw "invalid_payload";
  const operation = base ? (theme ? "edit" : "delete") : "create";
  const reply = await dispatch(target, {
    plugin: "settings",
    action: "theme",
    payload: {
      operation,
      scope: library.scope,
      ...(base && {
        id: base.id,
        revision: base.revision,
        writer: base.writer,
      }),
      ...(theme && { theme }),
    },
  });
  if (
    !isObject(reply) ||
    typeof reply.id !== "string" ||
    !validEntry(reply.entry, reply.id) ||
    (base && base.id !== reply.id) ||
    reply.entry.writer !== target ||
    reply.entry.revision !== (base?.revision ?? 0) + 1 ||
    !sameTheme(reply.entry.theme, theme)
  )
    throw "outcome_unknown";
  return { id: reply.id, entry: reply.entry };
}

export function themeError(error: unknown) {
  if (error === "busy") return "duplicateName";
  if (error === "outcome_unknown") return "uncertain";
  if (error === "unavailable" || error === "conflict") return "conflict";
  if (error === "offline") return "offline";
  return "saveFailed";
}
