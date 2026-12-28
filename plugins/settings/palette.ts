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

export function sameColors(a: Colors, b: Colors) {
  return roles.every(
    (role) => a[role]?.toLowerCase() === b[role]?.toLowerCase(),
  );
}

export const presets = {
  dark: {
    background: "#19191c",
    canvas: "#19191c",
    frame: "#111113",
    sidebar: "#111113",
    card: "#252529",
    popover: "#303035",
    foreground: "#f5f4f2",
    secondary: "#b7b6bd",
    primary: "#ff895e",
    selection: "#3a2824",
    border: "#2d2d31",
  },
  light: {
    background: "#fcfcfb",
    canvas: "#fcfcfb",
    frame: "#efeeeb",
    sidebar: "#efeeeb",
    card: "#f1f0ed",
    popover: "#ffffff",
    foreground: "#202021",
    secondary: "#626169",
    primary: "#bb4119",
    selection: "#fce7dc",
    border: "#e3e2df",
  },
  oled: {
    background: "#000000",
    canvas: "#000000",
    frame: "#000000",
    sidebar: "#000000",
    card: "#19191b",
    popover: "#29292d",
    foreground: "#f5f4f2",
    secondary: "#b7b6bd",
    primary: "#ff895e",
    selection: "#3a2824",
    border: "#1e1e21",
  },
  purple: {
    background: "#1e172c",
    canvas: "#211932",
    frame: "#140f20",
    sidebar: "#1a1328",
    card: "#2b2140",
    popover: "#33274a",
    foreground: "#f5eeff",
    secondary: "#c7b7dc",
    primary: "#ceafff",
    selection: "#493168",
    border: "#503d69",
  },
  red: {
    background: "#fff9f7",
    canvas: "#fdf2ef",
    frame: "#f5e1dc",
    sidebar: "#f9eae6",
    card: "#ffffff",
    popover: "#fffdfc",
    foreground: "#351416",
    secondary: "#5f3b3c",
    primary: "#891020",
    selection: "#f6c6c5",
    border: "#e6b5b4",
  },
} satisfies Record<string, Colors>;

const black = "#000000";
const white = "#ffffff";

function channels(color: string) {
  return [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16));
}

function mix(a: string, b: string, amount: number) {
  const end = channels(b);
  return (
    "#" +
    channels(a)
      .map((v, i) =>
        Math.round(v + amount * (end[i] - v))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

function luminance(color: string) {
  const [r, g, b] = channels(color).map((channel) => {
    const v = channel / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// Keep the requested hue and move only as far toward the safe endpoint as
// needed. Test quantized sRGB values, including the actual hover backgrounds.
function adjust(
  color: string,
  end: string,
  passes: (value: string) => boolean,
) {
  if (passes(color)) return color;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 10; i++) {
    const mid = (low + high) / 2;
    if (passes(mix(color, end, mid))) high = mid;
    else low = mid;
  }
  return mix(color, end, high);
}

export function palette(colors: Colors) {
  const dark =
    contrast(colors.background, white) > contrast(colors.background, black);
  const paper = dark ? black : white;
  const ink = dark ? white : black;
  // App surfaces share foreground tokens, including the settings form used
  // to fix a palette. Keep them on the same side of the luminance scale.
  const surface = (color: string) =>
    adjust(color, paper, (value) => contrast(value, ink) >= 8);
  const frame = surface(colors.frame);
  const background = surface(colors.background);
  const canvas = surface(colors.canvas);
  const sidebar = surface(colors.sidebar);
  const card = surface(colors.card);
  const popover = surface(colors.popover);
  let selection = surface(colors.selection);
  if (contrast(selection, sidebar) < 1.2) {
    const tint = surface(mix(sidebar, ink, 0.18));
    selection =
      contrast(tint, sidebar) >= 1.2 ? tint : mix(sidebar, paper, 0.4);
  }
  const muted = surface(mix(card, ink, 0.05));
  const surfaces = [
    background,
    canvas,
    frame,
    sidebar,
    card,
    popover,
    selection,
    muted,
  ];
  const hover = surfaces.map((color) => mix(color, ink, 0.08));
  const readable = (color: string, minimum: number) =>
    adjust(
      color,
      ink,
      (value) =>
        surfaces.every((bg) => contrast(bg, value) >= minimum) &&
        hover.every((bg) => contrast(bg, value) >= Math.min(minimum, 4.6)),
    );
  const foreground = readable(colors.foreground, 7);
  const secondary = readable(colors.secondary, 5);
  const primary = readable(colors.primary, 4.6);
  const primaryHover = adjust(
    mix(primary, paper, 0.08),
    ink,
    (v) =>
      contrast(v, paper) >= 4.6 && surfaces.every((bg) => contrast(bg, v) >= 3),
  );
  // Resolve overrides at display time so existing palettes and edits to their
  // base colors stay linked. Idle strokes are decorative, focus conveys state.
  const { border, control = border, separator = border } = colors;
  const focus = colors.focus ? readable(colors.focus, 3) : primary;
  const effective = {
    frame,
    background,
    canvas,
    sidebar,
    card,
    popover,
    selection,
    foreground,
    secondary,
    primary,
    border,
    control,
    separator,
    focus,
  };
  const variables = {
    "--frame": frame,
    "--background": background,
    "--canvas": canvas,
    "--sidebar": sidebar,
    "--card": card,
    "--popover": popover,
    "--muted": muted,
    "--accent": selection,
    "--selection": selection,
    "--highlight": primary,
    "--destructive": foreground,
    "--online": foreground,
    "--warning": foreground,
    "--foreground": foreground,
    "--muted-foreground": secondary,
    "--primary": primary,
    "--primary-foreground": paper,
    "--primary-hover": primaryHover,
    "--ring": focus,
    "--chart-5": secondary,
    "--border": border,
    "--sidebar-border": border,
    "--input": control,
    "--separator": separator,
    // Keep the thumb visible even when the fields blend into their surface.
    "--scrollbar-thumb": readable(border, 3),
  };
  return {
    mode: dark ? ("dark" as const) : ("light" as const),
    variables,
    effective,
  };
}

export type Palette = ReturnType<typeof palette>;
