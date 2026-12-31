import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import type { SavedTheme } from "../../../packages/plugin-sdk/src/themes";
import { presets } from "../../../plugins/theme-assist/palette";
import { newProfile, root, start } from "./harness";

const id = "inf.themes";
const empty = { revision: 0, themes: [] };

function theme(n: number): SavedTheme {
  return {
    id: `custom-${n.toString(16).padStart(32, "0")}`,
    name: `Theme ${n}`,
    colors: presets.dark,
  };
}

async function setup() {
  const profile = newProfile();
  const file = join(profile, "catalog.json");
  const plugins = await Promise.all(
    ["themes", "theme-assist"].map(async (name) => {
      const dir = join(root, "plugins", name);
      const { server } = await readPlugin(dir);
      return buildServer(dir, server);
    }),
  );
  await Bun.write(file, JSON.stringify(plugins));
  return () => start(profile, file);
}

test("the required theme library survives restart independently of the optional assistant", async () => {
  const launch = await setup();
  const core = launch();
  const first = {
    ...theme(1),
    installedAs: "Лунный сад",
    colors: { ...presets.light, focus: "#ABCDEF" },
  };
  const themes = [first, theme(2)];
  try {
    await expect(
      core.call("plugins.enable", { id, enabled: false }),
    ).rejects.toMatchObject({ code: "plugin_required" });
    await core.call("plugins.enable", {
      id: "inf.theme-assist",
      enabled: false,
    });
    expect(await core.plugin(id, "list")).toEqual(empty);
    expect(
      await core.plugin(id, "replace", { expectedRevision: 0, themes: [] }),
    ).toEqual(empty);
    const { cursor: after } = await core.call("state.snapshot");
    expect(
      await core.plugin(id, "replace", { expectedRevision: 0, themes }),
    ).toEqual({ revision: 1, themes });
    const reordered = {
      ...first,
      colors: Object.fromEntries(Object.entries(first.colors).reverse()),
    };
    expect(
      await core.plugin(id, "replace", {
        expectedRevision: 1,
        themes: [reordered, themes[1]],
      }),
    ).toEqual({ revision: 1, themes });
    // Only the real write should notify subscribers, without exposing the palette.
    expect(await core.call("events.list", { after })).toEqual([
      { kind: "plugin.changed", seq: after + 1, data: { plugin: id } },
    ]);
  } finally {
    await core.stop();
  }
  const reopened = launch();
  try {
    const read = () => reopened.plugin(id, "list");
    const desktop = await read();
    const phone = await read();
    expect(desktop).toEqual({ revision: 1, themes });
    const reversed = themes.slice().reverse();
    expect(
      await reopened.plugin(id, "replace", {
        expectedRevision: phone.revision,
        themes: reversed,
      }),
    ).toEqual({ revision: 2, themes: reversed });
    for (const stale of [[], reversed]) {
      await expect(
        reopened.plugin(id, "replace", {
          expectedRevision: desktop.revision,
          themes: stale,
        }),
      ).rejects.toMatchObject({ code: "revision_conflict" });
    }
    expect(await read()).toEqual({ revision: 2, themes: reversed });
    expect(
      await reopened.plugin(id, "replace", { expectedRevision: 2, themes: [] }),
    ).toEqual({ revision: 3, themes: [] });
    expect(await read()).toEqual({ revision: 3, themes: [] });
  } finally {
    await reopened.stop();
  }
});

test("strict theme data, unique IDs and case-insensitive names, up to 256 entries", async () => {
  const launch = await setup();
  const core = launch();
  const item = { ...theme(1), name: "Тема" };
  const themes = Array.from({ length: 256 }, (_, i) => theme(i));
  const invalid = { code: "invalid_params" };
  const initial = { expectedRevision: 0, themes: [item] };
  try {
    await expect(
      core.plugin(id, "list", { profile: "other" }),
    ).rejects.toMatchObject(invalid);
    for (const params of [
      { themes: [item] },
      { expectedRevision: 0 },
      { ...initial, profile: "other" },
      ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1, "0"].map(
        (expectedRevision) => ({ ...initial, expectedRevision }),
      ),
      ...[
        null,
        {},
        [null],
        [[]],
        [item, { ...item, name: "Other" }],
        [item, { ...theme(2), name: "тема" }],
        [...themes, theme(256)],
      ].map((themes) => ({ ...initial, themes })),
    ]) {
      await expect(core.plugin(id, "replace", params)).rejects.toMatchObject(
        invalid,
      );
    }
    for (const patch of [
      { id: "custom-" + "A".repeat(32) },
      { id: "custom-abc" },
      { id: "oled" },
      { name: " Тема" },
      { name: "" },
      { name: "a".repeat(49) },
      { name: "<svg/>" },
      { installedAs: null },
      { installedAs: " " },
      { installedAs: 42 },
      { script: "alert()" },
      { colors: { ...item.colors, background: undefined } },
      { colors: { ...item.colors, canvas: "#abc" } },
      { colors: { ...item.colors, control: "url(a)" } },
      { colors: { ...item.colors, unknown: "#abcdef" } },
    ]) {
      await expect(
        core.plugin(id, "replace", {
          expectedRevision: 0,
          themes: [{ ...item, ...patch }],
        }),
      ).rejects.toMatchObject(invalid);
    }
    expect(await core.plugin(id, "list")).toEqual(empty);
    expect(
      await core.plugin(id, "replace", { expectedRevision: 0, themes }),
    ).toEqual({ revision: 1, themes });
    expect(await core.plugin(id, "list")).toEqual({ revision: 1, themes });
  } finally {
    await core.stop();
  }
});
