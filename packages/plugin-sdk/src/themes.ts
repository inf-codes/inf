export const baseRoles = [
  "background",
  "canvas",
  "frame",
  "sidebar",
  "card",
  "popover",
  "foreground",
  "secondary",
  "primary",
  "selection",
  "border",
] as const;
export const optionalRoles = ["control", "separator", "focus"] as const;
export const roles = [...baseRoles, ...optionalRoles] as const;
export type Role = (typeof roles)[number];
export type Colors = Record<(typeof baseRoles)[number], string> &
  Partial<Record<(typeof optionalRoles)[number], string>>;
export type NamedTheme = { name: string; colors: Colors };
export type SavedTheme = NamedTheme & { id: string; installedAs?: string };
export const hex = /^#[\da-f]{6}$/i;
export const validName = (value: string) =>
  value === value.trim() && /^[\p{L}\p{M}\p{N} ._()-]{1,48}$/u.test(value);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && !!value && !Array.isArray(value);
}

export function validTheme(value: unknown): value is NamedTheme {
  if (
    !record(value) ||
    Object.keys(value).length !== 2 ||
    typeof value.name !== "string" ||
    !validName(value.name)
  )
    return false;
  return validColors(value.colors);
}

export function validSavedTheme(value: unknown): value is SavedTheme {
  if (!record(value)) return false;
  const { id, installedAs, ...theme } = value;
  return (
    typeof id === "string" &&
    /^custom-[a-f0-9]{32}$/.test(id) &&
    (!Object.hasOwn(value, "installedAs") ||
      (typeof installedAs === "string" && validName(installedAs))) &&
    validTheme(theme)
  );
}

export function validLibrary(value: unknown): value is SavedTheme[] {
  if (!Array.isArray(value) || value.length > 256) return false;
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of value) {
    if (!validSavedTheme(item)) return false;
    const name = item.name.toLowerCase();
    if (ids.has(item.id) || names.has(name)) return false;
    ids.add(item.id);
    names.add(name);
  }
  return true;
}

export function validColors(colors: unknown): colors is Colors {
  return (
    record(colors) &&
    baseRoles.every((role) => Object.hasOwn(colors, role)) &&
    Object.entries(colors).every(
      ([key, value]) =>
        roles.some((role) => role === key) &&
        typeof value === "string" &&
        hex.test(value),
    )
  );
}

export type ThemeProposal = {
  id: string;
  source: string;
  turnId: string;
  theme: NamedTheme;
};
