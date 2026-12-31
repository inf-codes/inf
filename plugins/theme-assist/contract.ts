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
