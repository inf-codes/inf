import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import { newProfile, root, start } from "./harness";

const id = "inf.preferences";
const empty = { revision: 0, values: {} };
const theme = "inf.codes.theme";
const voice = "inf.codes.voice.model";
const rail = "inf.workbench.rail.v1";
const width = "inf.workbench.sidebar-width";
const rightWidth = "inf.workbench.right-width";

async function setup() {
  const profile = newProfile();
  const file = join(profile, "catalog.json");
  const dir = join(root, "plugins/preferences");
  const { server } = await readPlugin(dir);
  await Bun.write(file, JSON.stringify([await buildServer(dir, server)]));
  return () => start(profile, file);
}

test("required preferences persist partial writes, resets and revision checks without leaking settings into events", async () => {
  const launch = await setup();
  const core = launch();
  const values = {
    [theme]: "custom-00112233445566778899aabbccddeeff",
    "inf.codes.codeScheme": "github-dark-high-contrast",
    "inf.codes.chat-list.confirm-delete": "false",
    "inf.chat-list.grouping": "recent",
    "inf.chat-list.waiting-first": "true",
    [rail]: JSON.stringify({
      order: ["inf.workbench", "inf.tasks-view/active", "demo.tools/Задачи 2"],
      hidden: ["inf.devices"],
    }),
    [width]: "224",
    [rightWidth]: "574",
    "inf.codes.voice": "local",
    [voice]: JSON.stringify({
      model: "parakeet-tdt-0.6b-v3-int8",
      language: "auto",
    }),
    "inf.codes.automatic-updates": "true",
  };
  const first = { revision: 1, values };
  try {
    await expect(
      core.call("plugins.enable", { id, enabled: false }),
    ).rejects.toMatchObject({ code: "plugin_required" });
    expect(await core.plugin(id, "read")).toEqual(empty);
    const { cursor: after } = await core.call("state.snapshot");
    const patch = (expectedRevision: number, changes: object) =>
      core.plugin(id, "patch", { expectedRevision, changes });
    expect(await patch(0, {})).toEqual(empty);
    expect(await patch(0, { [theme]: null })).toEqual(empty);
    expect(await patch(0, values)).toEqual(first);
    expect(await patch(1, values)).toEqual(first);
    for (const changes of [{}, values, { [theme]: null }]) {
      await expect(patch(0, changes)).rejects.toMatchObject({
        code: "revision_conflict",
      });
    }
    expect(await core.call("events.list", { after })).toEqual([
      { kind: "plugin.changed", seq: after + 1, data: { plugin: id } },
    ]);
  } finally {
    await core.stop();
  }
  const reopened = launch();
  try {
    expect(await reopened.plugin(id, "read")).toEqual(first);
    const { [theme]: _reset, ...retained } = values;
    const changes = {
      [width]: "480",
      [voice]: JSON.stringify({ language: "ru" }),
    };
    const second = { revision: 2, values: { ...retained, ...changes } };
    expect(
      await reopened.plugin(id, "patch", {
        expectedRevision: 1,
        changes: { ...changes, [theme]: null },
      }),
    ).toEqual(second);
    expect(await reopened.plugin(id, "read")).toEqual(second);
    const reset = Object.fromEntries(
      Object.keys(values).map((key) => [key, null]),
    );
    expect(
      await reopened.plugin(id, "patch", {
        expectedRevision: 2,
        changes: reset,
      }),
    ).toEqual({ revision: 3, values: {} });
  } finally {
    await reopened.stop();
  }
});

test("language preferences sync arbitrary locales without breaking older clients", async () => {
  const launch = await setup();
  const core = launch();
  const key = "inf.codes.locale";
  const current = { includeLocale: true };
  try {
    let revision = 0;
    for (const tag of ["fr", "zh-Hant-TW", "es-419", "sl-rozaj", "system"]) {
      const changes = { [key]: tag };
      expect(
        await core.plugin(id, "patch", {
          ...current,
          changes,
          expectedRevision: revision,
        }),
      ).toEqual({ revision: ++revision, values: changes });
      expect(await core.plugin(id, "read", current)).toEqual({
        revision,
        values: changes,
      });
      expect(await core.plugin(id, "read")).toEqual({ revision, values: {} });
    }
    // A previous client changing a different setting preserves the language.
    await core.plugin(id, "patch", {
      changes: { [theme]: "dark" },
      expectedRevision: revision,
    });
    expect(await core.plugin(id, "read", current)).toEqual({
      revision: ++revision,
      values: { [key]: "system", [theme]: "dark" },
    });
    expect(
      await core.plugin(id, "patch", {
        ...current,
        changes: { [key]: null },
        expectedRevision: revision,
      }),
    ).toEqual({ revision: ++revision, values: { [theme]: "dark" } });
  } finally {
    await core.stop();
  }
});

test("preferences reject unrecognized keys, unsafe values and malformed patches atomically", async () => {
  const launch = await setup();
  const core = launch();
  const invalid = { code: "invalid_params" };
  const initial = { expectedRevision: 0, changes: { [theme]: "dark" } };
  try {
    await expect(
      core.plugin(id, "read", { profile: "other" }),
    ).rejects.toMatchObject(invalid);
    for (const input of [
      { changes: {} },
      { expectedRevision: 0 },
      { ...initial, node: "other" },
      ...[-1, 0.1, "0", Number.MAX_SAFE_INTEGER + 1].map(
        (expectedRevision) => ({ ...initial, expectedRevision }),
      ),
      ...[
        [],
        null,
        5,
        "invalid",
        { [theme]: "dark", token: "secret" },
        { "inf.composer.v1": null },
        { "inf.codes.voice.model.node": "other" },
        { ["__proto__"]: null },
        { constructor: "false" },
        { [theme]: "custom-invalid" },
        { "inf.codes.codeScheme": "blue" },
        { "inf.codes.chat-list.confirm-delete": true },
        { "inf.chat-list.grouping": "other" },
        { "inf.chat-list.waiting-first": "yes" },
        { "inf.codes.automatic-updates": "1" },
        ...[
          true,
          "",
          "ru_RU",
          "pt--BR",
          "en/US",
          "../ja",
          "9",
          "x".repeat(200),
        ].map((value) => ({ "inf.codes.locale": value })),
        { "inf.codes.voice": "remote" },
        ...["223", "481", "247.1", "3e2", "0123"].map((size) => ({
          [width]: size,
        })),
        ...["319", "320.1", "0320", "999999"].map((size) => ({
          [rightWidth]: size,
        })),
        { [rail]: "{bad" },
        { [rail]: JSON.stringify({ order: [], hidden: [], token: "secret" }) },
        ...[
          {},
          [0],
          ["dup", "dup"],
          ["/home/file"],
          ["x".repeat(193)],
          Array.from({ length: 129 }, (_, n) => `tool-${n}`),
        ].map((order) => ({ [rail]: JSON.stringify({ order, hidden: [] }) })),
        { [voice]: "[]" },
        ...[
          { language: "unknown" },
          { language: "auto", model: "/bin/tool" },
          { model: "whisper-tiny" },
          { language: "ru", token: "secret" },
        ].map((value) => ({ [voice]: JSON.stringify(value) })),
      ].map((changes) => ({ expectedRevision: 0, changes })),
    ])
      await expect(core.plugin(id, "patch", input)).rejects.toMatchObject(
        invalid,
      );
    expect(await core.plugin(id, "read")).toEqual(empty);
  } finally {
    await core.stop();
  }
});

test("new dictation languages survive an older client's unrelated writes", async () => {
  const launch = await setup();
  const core = launch();
  const model = "tinyasr-en-ru-uk";
  const current = { includeVoiceLanguages: true };
  const choice = JSON.stringify({ model, language: "uk" });
  const legacy = JSON.stringify({ model, language: "auto" });
  try {
    expect(
      await core.plugin(id, "patch", {
        ...current,
        expectedRevision: 0,
        changes: { [voice]: choice },
      }),
    ).toEqual({ revision: 1, values: { [voice]: choice } });
    expect(await core.plugin(id, "read", { includeLocale: true })).toEqual({
      revision: 1,
      values: { [voice]: legacy },
    });
    expect(
      await core.plugin(id, "patch", {
        expectedRevision: 1,
        changes: { [theme]: "dark" },
      }),
    ).toEqual({ revision: 2, values: { [voice]: legacy, [theme]: "dark" } });
    expect(await core.plugin(id, "read", current)).toEqual({
      revision: 2,
      values: { [voice]: choice, [theme]: "dark" },
    });
  } finally {
    await core.stop();
  }
});
