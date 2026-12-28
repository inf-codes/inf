import type { Json, NetworkView } from "@inf.codes/plugin-sdk";
import { useSyncExternalStore } from "react";
import { compare, type Entry, readLibrary } from "./library";
import { type Palette, palette } from "./palette";

export const themes = ["dark", "light", "oled"] as const;
export type Theme = (typeof themes)[number];

const preference = "inf.codes.theme";
const defaultTheme: Theme = "dark";

interface ThemeWindow {
  matchMedia?(query: string): MediaQueryList;
  readonly localStorage: Pick<Storage, "getItem" | "setItem">;
  readonly document: {
    documentElement: {
      dataset: DOMStringMap;
      style?: Pick<CSSStyleDeclaration, "setProperty" | "removeProperty">;
      classList: Pick<DOMTokenList, "toggle">;
    };
  };
}

function isTheme(value: unknown): value is Theme {
  return themes.some((theme) => theme === value);
}

function readTheme(browser?: ThemeWindow): string {
  try {
    const saved = browser?.localStorage.getItem(preference);
    if (
      saved === "system" ||
      isTheme(saved) ||
      (saved && /^[a-f0-9]{64}\.[a-f0-9]{32}$/.test(saved))
    )
      return saved;
  } catch {
    // Embedded webviews may deny access to storage.
  }
  return defaultTheme;
}

export function createThemeStore(browser?: ThemeWindow) {
  const light = browser?.matchMedia?.("(prefers-color-scheme: light)");
  const system = (): Theme => (light?.matches ? "light" : "dark");
  let selected = readTheme(browser);
  let current: Theme | Palette =
    selected === "system"
      ? system()
      : isTheme(selected)
        ? selected
        : defaultTheme;
  let active: Entry | undefined;
  let draft: Palette | undefined;
  let previous: Palette | undefined;
  let sources:
    | { local: string | null; settings: Map<string, Json | undefined> }
    | undefined;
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
    const displayed = draft ?? current;
    const custom = isTheme(displayed) ? undefined : displayed;
    if (previous && !custom) {
      for (const key of Object.keys(previous.variables))
        root.style?.removeProperty(key);
      delete root.dataset.customFrame;
    }
    if (custom) {
      for (const [key, color] of Object.entries(custom.variables))
        root.style?.setProperty(key, color);
      root.dataset.customFrame = custom.variables["--frame"];
    }
    previous = custom;
    const mode = isTheme(displayed) ? displayed : displayed.mode;
    root.dataset.theme = mode;
    root.classList.toggle("dark", mode !== "light");
  }

  function notify() {
    apply(true);
    for (const listener of listeners) listener();
  }

  function followSystem() {
    current = system();
    notify();
  }

  function persist(value: string) {
    if (selected === "system")
      light?.removeEventListener("change", followSystem);
    selected = value;
    if (value === "system") light?.addEventListener("change", followSystem);
    sources = undefined;
    try {
      browser?.localStorage.setItem(preference, value);
    } catch {
      // Keep the new setting for this session even if persistence fails.
    }
  }

  function resolve(entry?: Entry) {
    if (entry && active && compare(entry, active) <= 0) return;
    if (!active && !entry) return;
    active = entry;
    if (entry?.theme) current = palette(entry.theme.colors);
    else {
      current = defaultTheme;
      // Missing snapshots can be temporary. Only a tombstone clears the preference.
      if (entry) persist(defaultTheme);
    }
    notify();
  }
  if (selected === "system") light?.addEventListener("change", followSystem);
  apply();

  return {
    getTheme: () => draft ?? current,
    getSelection: () =>
      selected === "system"
        ? selected
        : isTheme(current)
          ? current
          : selected.split(".")[1],
    setTheme(theme: Theme | "system") {
      if ((theme !== "system" && !isTheme(theme)) || theme === selected) return;
      persist(theme);
      active = undefined;
      current = theme === "system" ? system() : theme;
      notify();
    },
    selectCustom(scope: string, id: string, entry: Entry) {
      if (entry.theme) {
        persist(`${scope}.${id}`);
        active = undefined;
        resolve(entry);
      }
    },
    syncThemes(view: NetworkView) {
      if (selected === "system" || isTheme(selected)) return;
      // Theme resolution only uses the preferred node and the libraries.
      // Keep those references without retaining a whole chat snapshot.
      const nodes = Object.keys(view.nodes);
      const settings = (id: string) =>
        view.nodes[id].snapshot?.plugins.settings;
      const last = sources;
      if (
        last &&
        last.local === view.local &&
        last.settings.size === nodes.length &&
        nodes.every(
          (id) =>
            last.settings.has(id) && last.settings.get(id) === settings(id),
        )
      )
        return;
      sources = {
        local: view.local,
        settings: new Map(nodes.map((id) => [id, settings(id)])),
      };
      const [scope, id] = selected.split(".");
      const library = readLibrary(view);
      resolve(scope === library.scope ? library.entries.get(id) : undefined);
    },
    previewTheme(value?: Palette) {
      draft = value;
      notify();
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

export const { getTheme, setTheme, selectCustom, syncThemes, previewTheme } =
  store;

export function useSelection() {
  return useSyncExternalStore(
    store.subscribe,
    store.getSelection,
    () => defaultTheme,
  );
}

export function useAppearance() {
  return useSyncExternalStore(store.subscribe, getTheme, () => defaultTheme);
}

export function useTheme() {
  const appearance = useAppearance();
  return isTheme(appearance) ? appearance : appearance.mode;
}
