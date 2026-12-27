import { useSyncExternalStore } from "react";

export const themes = ["dark", "light", "oled"] as const;
export type Theme = (typeof themes)[number];

const preference = "inf.codes.theme";
const defaultTheme: Theme = "dark";

interface ThemeWindow {
  readonly localStorage: Pick<Storage, "getItem" | "setItem">;
  readonly document: {
    documentElement: {
      dataset: DOMStringMap;
      classList: Pick<DOMTokenList, "toggle">;
    };
  };
}

function isTheme(value: unknown): value is Theme {
  return themes.some((theme) => theme === value);
}

function readTheme(browser?: ThemeWindow): Theme {
  try {
    const saved = browser?.localStorage.getItem(preference);
    if (isTheme(saved)) return saved;
  } catch {
    // Embedded webviews may deny access to storage.
  }
  return defaultTheme;
}

export function createThemeStore(browser?: ThemeWindow) {
  let current = readTheme(browser);
  const listeners = new Set<() => void>();

  function apply(changing = false) {
    if (!browser) return;
    const root = browser.document.documentElement;
    if (changing && typeof requestAnimationFrame === "function") {
      root.dataset.switchingTheme = "";
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          delete root.dataset.switchingTheme;
        });
      });
    }
    root.dataset.theme = current;
    root.classList.toggle("dark", current !== "light");
  }

  apply();

  return {
    getTheme: (): Theme => current,
    setTheme(theme: Theme) {
      if (!isTheme(theme) || theme === current) return;
      current = theme;
      apply(true);
      try {
        browser?.localStorage.setItem(preference, current);
      } catch {
        // Keep the new setting for this session even if persistence fails.
      }
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const store = createThemeStore(
  typeof window !== "undefined" && typeof document !== "undefined"
    ? window
    : undefined,
);

export const { getTheme, setTheme } = store;

export function useTheme(): Theme {
  return useSyncExternalStore(store.subscribe, getTheme, () => defaultTheme);
}
