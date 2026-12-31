import { expect, test } from "bun:test";
import { Registry } from "@inf.codes/ui-runtime";
import { appendPage, link, pluginId, validRepo } from "../model";
import manifest from "../plugin.json";
import view from "../ui";

test("overlapping pages preserve the order, newest row and new cursor", () => {
  expect(
    appendPage(
      {
        nodes: [
          { id: "1", name: "Old" },
          { id: "2", name: "Two" },
        ],
        next: "A",
      },
      {
        nodes: [
          { id: "1", name: "Updated" },
          { id: "3", name: "Three" },
        ],
        next: "B",
      },
    ),
  ).toEqual({
    nodes: [
      { id: "1", name: "Updated" },
      { id: "2", name: "Two" },
      { id: "3", name: "Three" },
    ],
    next: "B",
  });
});

test("the workbench page and launcher follow activation on local and paired clients", () => {
  const area = "workbench.pages/v1";
  const rail = "workbench.tools/v1";
  const page = `${pluginId}/github`;
  const registry = new Registry("inf.workbench");
  registry.register("inf.workbench", (ui) => {
    ui.slots.add("app.root/v1", () => null);
    ui.navigation.defineArea(area);
  });
  const unregister = registry.register(pluginId, view);
  expect(registry.get(rail).map((entry) => entry.id)).toEqual([manifest.id]);
  expect(manifest.requires.slots).toEqual([rail, area]);
  const clients = ["local:desktop", "remote:phone"].map((id) =>
    registry.historyFor(id),
  );
  for (const client of clients) {
    expect(client.canOpen(area, page)).toBe(true);
    expect(() => client.open(area, page, { action: "launch" })).toThrow();
    client.open(area, page, {});
    expect(client.get(area).routes).toEqual([{ page, params: {} }]);
  }
  registry.setEnabled(pluginId, false);
  expect(registry.get(rail)).toHaveLength(0);
  for (const client of clients) {
    expect(client.get(area).routes).toEqual([]);
    expect(client.canOpen(area, page)).toBe(false);
  }
  registry.setEnabled(pluginId, true);
  expect(registry.get(rail)).toHaveLength(1);
  unregister();
  expect(registry.get(rail)).toHaveLength(0);
});

test("repository input and external links use an exact owner/name and GitHub paths", () => {
  for (const invalid of [
    "owner",
    "https://github.com/x/y",
    "x/y/1",
    "@x/a",
    "org/.",
    "org/..",
    "x/*",
    "x/a?x",
    "x/a#1",
    "x/a%2Fb",
    "x/ a",
  ]) {
    expect(validRepo(invalid)).toBe(false);
  }
  const repo = "org-name/.github";
  expect(validRepo(repo)).toBe(true);
  expect(link({ repo, kind: "issue", number: 31 })).toBe(
    "https://github.com/org-name/.github/issues/31",
  );
  expect(link({ repo, kind: "pr", number: 31 })).toBe(
    "https://github.com/org-name/.github/pull/31",
  );
});
