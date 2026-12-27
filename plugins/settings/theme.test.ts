import { expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createThemeStore,
  getTheme,
  type Theme,
  themes,
  useTheme,
} from "./theme";

function webview(saved?: string) {
  const values = new Map<string, string>();
  if (saved) values.set("inf.codes.theme", saved);
  const dataset: DOMStringMap = {};
  const toggle = mock((_name: string, force?: boolean) => !!force);
  return {
    document: { documentElement: { dataset, classList: { toggle } } },
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    },
  };
}

test("theme defaults to dark without a DOM and rejects unknown saved settings", () => {
  expect(getTheme()).toBe("dark");
  expect(renderToStaticMarkup(createElement(() => useTheme()))).toBe("dark");
  const browser = webview("unknown");
  const store = createThemeStore(browser);
  expect(store.getTheme()).toBe("dark");
  expect(browser.document.documentElement.dataset.theme).toBe("dark");
});

test("stored themes apply immediately, update Tailwind and subscribers once and persist", () => {
  const browser = webview("light");
  const root = browser.document.documentElement;
  const store = createThemeStore(browser);
  expect(root.dataset.theme).toBe("light");
  expect(root.classList.toggle).toHaveBeenLastCalledWith("dark", false);
  const listener = mock(() => store.getTheme());
  const unsubscribe = store.subscribe(listener);
  for (const theme of themes) {
    store.setTheme(theme);
    store.setTheme(theme);
    expect(root.dataset.theme).toBe(theme);
    expect(root.classList.toggle).toHaveBeenLastCalledWith(
      "dark",
      theme !== "light",
    );
    expect(createThemeStore(browser).getTheme()).toBe(theme);
  }
  unsubscribe();
  store.setTheme("light");
  expect(listener.mock.results.map((result) => result.value)).toEqual([
    ...themes,
  ]);
});

test("a webview without storage still updates the active theme", () => {
  const browser = webview();
  const store = createThemeStore({
    document: browser.document,
    get localStorage(): Storage {
      throw new Error("storage disabled");
    },
  });
  store.setTheme("oled");
  expect(store.getTheme()).toBe("oled");
  expect(browser.document.documentElement.dataset.theme).toBe("oled");
  expect(
    browser.document.documentElement.classList.toggle,
  ).toHaveBeenLastCalledWith("dark", true);
});

const css = await Bun.file(
  new URL("../../packages/ui/src/styles/themes.css", import.meta.url),
).text();

function palette(theme: Theme) {
  const start = css.indexOf(`:root[data-theme="${theme}"]`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rule = css.slice(start, css.indexOf("}", start));
  expect(rule).toContain(`[data-theme-preview="${theme}"]`);
  const tokens: Record<string, number> = {};
  for (const [, name, red, green, blue, alpha] of rule.matchAll(
    /--([\w-]+): #([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})?;/gi,
  )) {
    expect(red).toBe(green);
    expect(red).toBe(blue);
    tokens[name] = Number.parseInt(red, 16);
    if (alpha) tokens[`${name}-alpha`] = Number.parseInt(alpha, 16) / 255;
  }
  return tokens;
}

// R = G = B, so the linearized sRGB channel is the relative luminance.
function contrast(a: number, b: number) {
  function linear(channel: number) {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }
  return (linear(Math.max(a, b)) + 0.05) / (linear(Math.min(a, b)) + 0.05);
}

function blend(over: number, under: number, opacity: number) {
  return Math.round(over * opacity + under * (1 - opacity));
}

test("the three monochrome themes include black OLED surfaces and neutral status colors", () => {
  expect(themes).toEqual(["dark", "light", "oled"]);
  expect(css).not.toContain("gradient(");
  expect(css).toContain("--online: var(--foreground)");
  expect(css).toContain("--destructive: var(--foreground)");
  const oled = palette("oled");
  for (const surface of ["background", "frame", "sidebar"])
    expect(oled[surface]).toBe(0);
  expect(palette("dark").background).toBeGreaterThan(0);
  expect(palette("light").background).toBe(255);
});

for (const theme of themes) {
  test(`${theme} keeps dividers subtle and text and focus rings legible on all surfaces`, () => {
    const colors = palette(theme);
    const foreground = colors.foreground;
    const muted = colors["muted-foreground"];
    for (const role of [
      "background",
      "canvas",
      "frame",
      "sidebar",
      "card",
      "popover",
      "muted",
      "accent",
    ]) {
      const surface = colors[role];
      expect(contrast(foreground, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(muted, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colors["chart-5"], surface)).toBeGreaterThanOrEqual(3);
      expect(
        contrast(blend(colors.ring, surface, 0.5), surface),
      ).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(colors.border, colors.background)).toBeLessThan(1.3);
    expect(contrast(colors["sidebar-border"], colors.sidebar)).toBeLessThan(
      1.3,
    );
    const opacity = colors["input-alpha"];
    expect(opacity).toBeGreaterThanOrEqual(0.1);
    expect(opacity).toBeLessThanOrEqual(0.14);
    // Check tinted fields and the hover state of destructive actions.
    const field =
      theme === "light"
        ? colors.popover
        : blend(colors.input, colors.popover, opacity * 0.3);
    expect(
      contrast(blend(colors.ring, field, 0.5), field),
    ).toBeGreaterThanOrEqual(3);
    expect(contrast(muted, field)).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(foreground, blend(foreground, colors.popover, 0.2)),
    ).toBeGreaterThanOrEqual(4.5);
  });
}
