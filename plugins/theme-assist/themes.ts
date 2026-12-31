import { preferenceEdited } from "@inf.codes/ui/lib/preferences";
import { useCore } from "@inf.codes/ui-runtime";
import { useMemo, useSyncExternalStore } from "react";
import {
  type NamedTheme,
  presets,
  type SavedTheme,
  sameColors,
  validLibrary,
  validTheme,
} from "./palette";

export type { SavedTheme } from "./palette";

const libraryKey = "inf.codes.customThemes";
const firstNode = `${libraryKey}.owner`;
const lastNode = `${libraryKey}.last`;
const selectionKey = "inf.codes.theme";
const changed = "inf.settings.appearance";

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(changed, listener);
  window.addEventListener("inf.preferences.applied", listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(changed, listener);
    window.removeEventListener("inf.preferences.applied", listener);
  };
}

export function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function useSetting(key: string) {
  return useSyncExternalStore(subscribe, () => read(key));
}

export function writeSetting(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    throw Error("Could not save your changes on this device.");
  }
  if (key === selectionKey || key === "inf.codes.codeScheme")
    preferenceEdited(key, value);
  window.dispatchEvent(new Event(changed));
}

// Keep the original array for the first computer, including themes created
// before pairing. Never seed a second computer from the first one's cache.
export function libraryKeyFor(node: string | undefined) {
  const owner = read(firstNode);
  const target = node ?? read(lastNode);
  return !owner || !target || target === owner
    ? libraryKey
    : `${libraryKey}.${target}`;
}
export function rememberComputer(node: string) {
  if (!read(firstNode)) writeSetting(firstNode, node);
  if (read(lastNode) !== node) writeSetting(lastNode, node);
}

// A missing cache may be restored from the last sync. Only an explicit []
// represents removal of every theme. Never publish a partial or corrupt cache.
export function cachedLibrary(key: string, fallback: SavedTheme[] = []) {
  const raw = localStorage.getItem(key);
  if (raw === null) return fallback;
  const value: unknown = JSON.parse(raw);
  if (!validLibrary(value)) throw Error("Invalid saved theme library.");
  return value;
}

function library(raw: string | null): SavedTheme[] {
  if (raw === null) return [];
  try {
    const data: unknown = JSON.parse(raw);
    return validLibrary(data) ? data : [];
  } catch {
    return [];
  }
}

export function installedTheme(themes: SavedTheme[], theme: NamedTheme) {
  return themes.find(
    (item) =>
      (item.installedAs ?? item.name) === theme.name &&
      sameColors(item.colors, theme.colors),
  );
}

export function availableName(themes: SavedTheme[], original: string) {
  const taken = new Set(themes.map((item) => item.name.toLowerCase()));
  let name = original;
  for (let n = 2; taken.has(name.toLowerCase()); n++) {
    const suffix = ` (${n})`;
    name =
      Array.from(original)
        .slice(0, 48 - suffix.length)
        .join("")
        .trimEnd() + suffix;
  }
  return name;
}

export function newId() {
  return `custom-${crypto
    .getRandomValues(new Uint8Array(16))
    .reduce(
      (result, byte) => result + byte.toString(16).padStart(2, "0"),
      "",
    )}`;
}

function save(
  key: string,
  theme: NamedTheme,
  options: { id?: string; install?: boolean },
) {
  if (!validTheme(theme))
    throw Error("This theme has an invalid name or palette.");
  const themes = cachedLibrary(key);
  if (options.install) {
    const match = installedTheme(themes, theme);
    if (match) return match.id;
  }
  if (options.id && !themes.some((item) => item.id === options.id))
    throw Error("This theme is no longer installed.");
  if (!options.id && themes.length >= 256)
    throw Error("A library can hold up to 256 themes.");
  const name = availableName(
    themes.filter((item) => item.id !== options.id),
    theme.name,
  );
  if (name !== theme.name && !options.install)
    throw Error("You already have a theme with this name.");
  const id = options.id ?? newId();
  const item: SavedTheme = { id, name, colors: theme.colors };
  if (name !== theme.name) item.installedAs = theme.name;
  const next = options.id
    ? themes.map((old) => (old.id === id ? item : old))
    : [...themes, item];
  writeSetting(key, JSON.stringify(next));
  return id;
}

export function select(id: string) {
  writeSetting(selectionKey, id);
}

function remove(key: string, id: string) {
  const next = cachedLibrary(key).filter((item) => item.id !== id);
  writeSetting(key, JSON.stringify(next));
  if (read(selectionKey) === id) select("system");
}

export function useThemes() {
  const { state } = useCore();
  const key = libraryKeyFor(state?.identity.nodeId);
  const raw = useSetting(key);
  const themes = useMemo(() => library(raw), [raw]);
  const id = useSetting(selectionKey) ?? "system";
  const active = themes.find((theme) => theme.id === id);
  return {
    themes,
    active,
    selected: active || Object.hasOwn(presets, id) ? id : "system",
    select,
    install: (theme: NamedTheme) => save(key, theme, { install: true }),
    save: (theme: NamedTheme, id?: string) => save(key, theme, { id }),
    remove: (id: string) => remove(key, id),
  };
}
