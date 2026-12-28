import { expect, test } from "bun:test";
import { mergeState } from "@inf.codes/plugin-sdk";
import { official } from "../index";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { access, inventory } from "./model";

test("slot inspectors require an explicit choice, including with a fresh peer snapshot", () => {
  const initial = mergeState({ local: "mac", nodes: {} }, official);
  for (const id of ["slot-catalog", "slot-overlay"]) {
    const entry = initial.catalog.get(id);
    expect(entry?.status).toBe("disabled");
    const status = (revision: number, status: string) => {
      const choice = {
        manifest: {
          id,
          title: id,
          api: 1,
          version: "1",
          slot: "activityBar",
          methods: [],
          calls: [],
        },
        required: false,
        digest: null,
        revision,
        writer: "mac",
        status,
      };
      const snapshot = { revision, plugins: { plugins: { [id]: choice } } };
      return mergeState(
        { local: "mac", nodes: { mac: { online: true, snapshot } } },
        official,
      ).catalog.get(id)?.status;
    };
    expect(status(0, "enabled")).toBe("disabled");
    expect(status(1, "enabled")).toBe("enabled");
    expect(status(2, "disabled")).toBe("disabled");
  }
});

test("the directory covers every static render target and distinguishes restricted slots", async () => {
  expect(Object.keys(en.slots)).toEqual(Object.keys(ru.slots));
  const names = new Set([
    "root",
    "composer-actions",
    "editor.toolbar",
    "page.plugins",
    "title.plugins",
    "page.settings",
    "title.settings",
  ]);
  const directory = `${import.meta.dir}/..`;
  for await (const path of new Bun.Glob("*/*.tsx").scan(directory)) {
    if (path.includes(".test.")) continue;
    const source = await Bun.file(`${directory}/${path}`).text();
    for (const match of source.matchAll(
      /<(PluginSlot|Slot)\s+name="([^"]+)"/g,
    )) {
      names.add(
        match[1] === "Slot" ? match[2] : `${path.split("/")[0]}.${match[2]}`,
      );
    }
  }
  expect(
    inventory(en.slots, [], "")
      .map(({ name }) => name)
      .sort(),
  ).toEqual([...names].sort());
  expect(access("activityBar")).toBe("internal");
  expect(access("chat-list.footer")).toBe("internal");
  expect(access("chat-renderer.blocks")).toBe("internal");
  expect(access("chat-renderer.text")).toBe("internal");
  expect(access("chats.runtime")).toBe("service");
  expect(access("chats.settings")).toBe("internal");
  expect(access("chats.widgets")).toBe("public");
  expect(access("chat-composer.actions")).toBe("public");
});

test("live slots preserve their owner, even when empty, and merge repeated instances", () => {
  const rows = inventory(
    {},
    [
      { dataset: { infSlot: "first.body", contributors: "one two" } },
      { dataset: { infSlot: "first.body", contributors: "one" } },
      { dataset: { infSlot: "second.body" } },
      { dataset: { infSlot: "app.private", builtin: "one" } },
    ],
    "Nested",
  );
  expect(rows.map(({ name, count, access }) => [name, count, access])).toEqual([
    ["first.body", 2, "public"],
    ["second.body", 1, "public"],
    ["app.private", 1, "internal"],
  ]);
  expect([...rows[0].contributors]).toEqual(["one", "two"]);
});
