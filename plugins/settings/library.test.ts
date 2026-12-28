import { expect, mock, test } from "bun:test";
import type { Json, NetworkView } from "@inf.codes/plugin-sdk";
import {
  changeTheme,
  type Entry,
  namedThemes,
  readLibrary,
  sameTheme,
} from "./library";
import {
  type Colors,
  contrast,
  optionalRoles,
  palette,
  presets,
  roles,
  validTheme,
} from "./palette";
import { createThemeStore } from "./theme";

const scope = "a".repeat(64);
const id = "b".repeat(32);
const theme = { name: "Plum", colors: presets.purple };
const first = { revision: 1, writer: "mac", theme };
const renamed = {
  revision: 2,
  writer: "linux",
  theme: { name: "Cherry", colors: presets.red },
};

function node(entry: Json, online = true, group = scope) {
  return {
    online,
    snapshot: {
      revision: 1,
      plugins: { settings: { scope: group, themes: { [id]: entry } } },
    },
  };
}

function view(entry: Entry, group = scope): NetworkView {
  return { local: "mac", nodes: { mac: node(entry, true, group) } };
}

test("theme records allow only exact opaque colors and known fields", () => {
  expect(validTheme(theme)).toBe(true);
  for (const name of [
    "",
    "  ",
    "<a>",
    "url(https://example.org)",
    "https://example.org",
    "x".repeat(49),
  ])
    expect(validTheme({ ...theme, name })).toBe(false);
  for (const field of [
    "#1234",
    "#abcd",
    "rgba(0,0,0,0)",
    "#fffffff",
    "url(https://example.org)",
    42,
    null,
    "var(--a)",
  ]) {
    for (const role of ["card", ...optionalRoles])
      expect(
        validTheme({ ...theme, colors: { ...theme.colors, [role]: field } }),
      ).toBe(false);
  }
  expect(validTheme({ ...theme, extra: "#000000" })).toBe(false);
  expect(
    validTheme({ ...theme, colors: { ...theme.colors, script: "#abcdef" } }),
  ).toBe(false);
  expect(
    readLibrary({
      local: null,
      nodes: {
        old: { online: true, snapshot: null },
        broken: node({ ...first, theme: { ...theme, css: "x" } }),
      },
    }).entries.size,
  ).toBe(0);
});

test("optional strokes stay linked until overridden and participate in equality and save checks", async () => {
  const { border, ...missing } = theme.colors;
  expect(
    validTheme({ ...theme, colors: { ...missing, control: border } }),
  ).toBe(false);
  for (const role of optionalRoles) {
    const extended = {
      ...theme,
      colors: { ...theme.colors, [role]: "#abccde" },
    };
    expect(validTheme(extended)).toBe(true);
    expect(sameTheme(theme, extended)).toBe(false);
    expect(
      sameTheme(extended, {
        ...theme,
        colors: { ...theme.colors, [role]: "#ABCCDE" },
      }),
    ).toBe(true);
    const dispatch = mock(async () => ({ id, entry: first }));
    await expect(
      changeTheme(dispatch, readLibrary(view(first)), extended),
    ).rejects.toBe("outcome_unknown");
    expect(dispatch).toHaveBeenCalledTimes(1);
  }
  const colors = { ...presets.dark, border: "#383838", primary: "#3ECF8E" };
  const base = palette(colors).variables;
  expect(base["--input"]).toBe(colors.border);
  expect(base["--separator"]).toBe(colors.border);
  expect(base["--ring"]).toBe(base["--primary"]);
  expect(contrast(base["--input"], base["--card"])).toBeLessThan(1.6);
  const overrides = {
    control: "#444444",
    separator: "#282828",
    focus: "#ffdddd",
  };
  const custom = palette({ ...colors, ...overrides }).variables;
  expect(custom).toEqual({
    ...base,
    "--input": overrides.control,
    "--separator": overrides.separator,
    "--ring": overrides.focus,
  });
});

test("per-theme versions prefer a live current writer, never an older host or another group", async () => {
  const latest = { ...renamed, revision: 10 };
  const sources = {
    local: "mac",
    nodes: {
      mac: node(first),
      linux: node(latest, false),
      other: node({ ...latest, revision: 11 }, true, "d".repeat(64)),
    },
  };
  const lib = readLibrary(sources);
  const [base] = namedThemes(lib);
  expect(base.theme).toEqual(renamed.theme);
  const dispatch = mock(async () => {
    throw "outcome_unknown";
  });
  await expect(changeTheme(dispatch, lib, null, base)).rejects.toBe("offline");
  expect(dispatch).not.toHaveBeenCalled();
  sources.nodes.mac = node(latest);
  const synced = readLibrary(sources);
  await expect(
    changeTheme(dispatch, synced, null, { ...first, id }),
  ).rejects.toBe("conflict");
  await expect(changeTheme(dispatch, synced, null, base)).rejects.toBe(
    "outcome_unknown",
  );
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledWith("mac", {
    plugin: "settings",
    action: "theme",
    payload: { scope, id, writer: "linux", revision: 10, operation: "delete" },
  });
  sources.nodes.linux = node({ ...first, theme: null });
  expect(namedThemes(readLibrary(sources))).toEqual([]);
});

test("device choice survives a missing snapshot and restart, stays local and resets on deletion", () => {
  let saved = "oled";
  const styles = new Map<string, string>();
  const root = {
    dataset: {} as DOMStringMap,
    classList: { toggle: mock(() => true) },
    style: {
      setProperty: (key: string, value: string | null) => {
        styles.set(key, value ?? "");
      },
      removeProperty: (key: string) => {
        styles.delete(key);
        return "";
      },
    },
  };
  const browser = {
    document: { documentElement: root },
    localStorage: {
      getItem: () => saved,
      setItem: (_: string, value: string) => {
        saved = value;
      },
    },
  };
  const store = createThemeStore(browser);
  store.syncThemes(view(first));
  expect(store.getSelection()).toBe("oled");
  store.previewTheme(palette(presets.red));
  expect(root.dataset.theme).toBe("light");
  expect(saved).toBe("oled");
  store.previewTheme();
  expect(root.dataset.theme).toBe("oled");
  expect(styles.size).toBe(0);
  store.selectCustom(scope, id, first);
  expect(styles.get("--background")).toBe(presets.purple.background);
  expect(saved).toBe(`${scope}.${id}`);
  const reopened = createThemeStore(browser);
  reopened.syncThemes({ local: null, nodes: {} });
  expect(reopened.getSelection()).toBe("dark");
  reopened.syncThemes(view(first));
  expect(reopened.getSelection()).toBe(id);
  reopened.syncThemes(view(renamed));
  expect(root.dataset.theme).toBe("light");
  reopened.syncThemes(view(first));
  expect(styles.get("--background")).toBe(presets.red.background);
  reopened.syncThemes(view(first, "c".repeat(64)));
  expect(styles.size).toBe(0);
  reopened.syncThemes(view(renamed));
  reopened.syncThemes(view({ ...first, theme: null }));
  expect(styles.size).toBe(0);
  expect(saved).toBe("dark");
  expect(root.dataset.customFrame).toBeUndefined();
});

test("extreme and mixed palettes keep text, focus, selection and button states legible", () => {
  const inputs: Colors[] = Object.values(presets);
  for (const shade of [
    "#000000",
    "#ffffff",
    "#777777",
    "#ff0000",
    "#5300ff",
    "#fc00d8",
  ]) {
    inputs.push({
      ...presets.light,
      background: shade,
      foreground: shade,
      secondary: shade,
      primary: shade,
      focus: shade,
      selection: shade,
      sidebar: shade,
      card: "#000000",
    });
  }
  for (const colors of inputs) {
    const before = { ...colors };
    const { variables: v, effective } = palette(colors);
    expect(colors).toEqual(before);
    expect(Object.keys(effective).sort()).toEqual([...roles].sort());
    for (const surface of [
      v["--frame"],
      v["--background"],
      v["--card"],
      v["--sidebar"],
      v["--canvas"],
      v["--popover"],
      v["--muted"],
      v["--accent"],
    ]) {
      for (const label of [
        v["--foreground"],
        v["--muted-foreground"],
        v["--primary"],
      ])
        expect(contrast(surface, label)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(surface, v["--ring"])).toBeGreaterThanOrEqual(3);
      expect(contrast(surface, v["--scrollbar-thumb"])).toBeGreaterThanOrEqual(
        3,
      );
    }
    for (const fill of [v["--primary"], v["--primary-hover"]])
      expect(contrast(fill, v["--primary-foreground"])).toBeGreaterThanOrEqual(
        4.5,
      );
  }
});
