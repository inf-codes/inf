import { useMemo, useSyncExternalStore } from "react";
import {
  type NamedTheme,
  presets,
  sameColors,
  validName,
  validTheme,
} from "./palette";

const libraryKey = "inf.codes.customThemes";
const selectionKey = "inf.codes.theme";
const changed = "inf.settings.appearance";
export type SavedTheme = NamedTheme & { id: string; installedAs?: string };

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(changed, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(changed, listener);
  };
}

function read(key: string) {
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
  window.dispatchEvent(new Event(changed));
}

function library(raw: string | null): SavedTheme[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    const ids = new Set<string>();
    return data.filter((entry) => {
      if (!entry || typeof entry !== "object") return false;
      const { id, installedAs, ...theme } = entry;
      if (
        typeof id !== "string" ||
        !/^custom-[a-f0-9]{32}$/.test(id) ||
        ids.has(id) ||
        (installedAs !== undefined &&
          (typeof installedAs !== "string" || !validName(installedAs))) ||
        !validTheme(theme)
      )
        return false;
      ids.add(id);
      return true;
    });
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

function save(theme: NamedTheme, options: { id?: string; install?: boolean }) {
  if (!validTheme(theme))
    throw Error("This theme has an invalid name or palette.");
  // Re-read on write so an editor left open cannot replace the entire library
  // with an old snapshot after a theme was installed in another window.
  const themes = library(read(libraryKey));
  if (options.install) {
    const match = installedTheme(themes, theme);
    if (match) return match.id;
  }
  if (options.id && !themes.some((item) => item.id === options.id))
    throw Error("This theme is no longer installed.");
  const taken = new Set(
    themes
      .filter((item) => item.id !== options.id)
      .map((item) => item.name.toLowerCase()),
  );
  let name = theme.name;
  for (let n = 2; taken.has(name.toLowerCase()); n++) {
    if (!options.install)
      throw Error("You already have a theme with this name.");
    const suffix = ` (${n})`;
    name =
      Array.from(theme.name)
        .slice(0, 48 - suffix.length)
        .join("")
        .trimEnd() + suffix;
  }
  const id =
    options.id ??
    `custom-${crypto
      .getRandomValues(new Uint8Array(16))
      .reduce(
        (result, byte) => result + byte.toString(16).padStart(2, "0"),
        "",
      )}`;
  const item: SavedTheme = { id, name, colors: theme.colors };
  if (name !== theme.name) item.installedAs = theme.name;
  const next = options.id
    ? themes.map((old) => (old.id === id ? item : old))
    : [...themes, item];
  writeSetting(libraryKey, JSON.stringify(next));
  return id;
}

function select(id: string) {
  writeSetting(selectionKey, id);
}

function remove(id: string) {
  const next = library(read(libraryKey)).filter((item) => item.id !== id);
  writeSetting(libraryKey, JSON.stringify(next));
  if (read(selectionKey) === id) select("system");
}

export function useThemes() {
  const raw = useSetting(libraryKey);
  const themes = useMemo(() => library(raw), [raw]);
  const id = useSetting(selectionKey) ?? "system";
  const active = themes.find((theme) => theme.id === id);
  return {
    themes,
    active,
    selected: active || Object.hasOwn(presets, id) ? id : "system",
    select,
    install: (theme: NamedTheme) => save(theme, { install: true }),
    save: (theme: NamedTheme, id?: string) => save(theme, { id }),
    remove,
  };
}
