import { type Colors, roles } from "./contract";

export * from "./contract";

export function sameColors(a: Colors, b: Colors) {
  return roles.every(
    (role) => a[role]?.toLowerCase() === b[role]?.toLowerCase(),
  );
}

export const presets = {
  dark: {
    background: "#181818",
    canvas: "#181818",
    frame: "#111111",
    sidebar: "#141414",
    card: "#202020",
    popover: "#242424",
    foreground: "#f2f2f2",
    secondary: "#adadad",
    primary: "#f2f2f2",
    selection: "#343434",
    border: "#2d2d2d",
  },
  light: {
    background: "#ffffff",
    canvas: "#fafafa",
    frame: "#f5f5f5",
    sidebar: "#f8f8f8",
    card: "#ffffff",
    popover: "#ffffff",
    foreground: "#181818",
    secondary: "#595959",
    primary: "#181818",
    selection: "#e5e5e5",
    border: "#e5e5e5",
  },
  oled: {
    background: "#000000",
    canvas: "#000000",
    frame: "#000000",
    sidebar: "#000000",
    card: "#101010",
    popover: "#111111",
    foreground: "#f4f4f4",
    secondary: "#b2b2b2",
    primary: "#f4f4f4",
    selection: "#242424",
    border: "#1a1a1a",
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
