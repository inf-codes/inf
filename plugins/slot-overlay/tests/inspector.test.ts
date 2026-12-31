import { expect, test } from "bun:test";
import { catalog, createInspector, shortcut } from "../inspector";

const slots = [
  { name: "workbench.tools/v1", owners: ["inf.settings", "acme.tools"] },
  { name: "acme.nested/v2", owners: [] },
  { name: "chat.extra/v1", owners: ["acme.extension"] },
  { name: "workbench.tools/v1", owners: ["acme.tools"] },
] as const;
const mounts = new Map([
  ["workbench.tools/v1", { mounted: 2, visible: 1, empty: 0 }],
  ["acme.nested/v2", { mounted: 1, visible: 0, empty: 0 }],
  ["other.dynamic/v1", { mounted: 1, visible: 1, empty: 1 }],
]);

test("catalog keeps registered, hidden, ownerless and newly mounted names with exact IDs", () => {
  const rows = catalog(slots, mounts, "", "All");
  expect(rows.map((row) => row.name)).toEqual([
    "acme.nested/v2",
    "chat.extra/v1",
    "other.dynamic/v1",
    "workbench.tools/v1",
  ]);
  expect(rows[2].owners).toEqual([]);
  expect(rows[3].owners).toEqual(["acme.tools", "inf.settings"]);
  expect(rows[3].count).toEqual({ mounted: 2, visible: 1, empty: 0 });
  expect(catalog(slots, mounts, "  Acme.TOOLS ", "All")).toEqual([rows[3]]);
  expect(catalog(slots, mounts, "NESTED/v2", "All")).toEqual([rows[0]]);
  expect(catalog(slots, mounts, "missing", "All")).toEqual([]);
  expect(slots[0].owners).toEqual(["inf.settings", "acme.tools"]);
});

test("mounted, visible, empty and unowned mean different things", () => {
  const names = (filter: Parameters<typeof catalog>[3], query = "") =>
    catalog(slots, mounts, query, filter).map((row) => row.name);
  expect(names("Mounted")).toEqual([
    "acme.nested/v2",
    "other.dynamic/v1",
    "workbench.tools/v1",
  ]);
  expect(names("Visible")).toEqual(["other.dynamic/v1", "workbench.tools/v1"]);
  expect(names("Empty")).toEqual(["other.dynamic/v1"]);
  expect(names("Unowned")).toEqual(["acme.nested/v2", "other.dynamic/v1"]);
  expect(names("Visible", "acme.extension")).toEqual([]);
  expect(names("Mounted", "acme.tools")).toEqual(["workbench.tools/v1"]);
});

test("temporary isolation and geometry disappear on stop, even after a late measurement", () => {
  const inspector = createInspector();
  const updates: boolean[] = [];
  const unsubscribe = inspector.subscribe(() =>
    updates.push(inspector.snapshot().active),
  );
  expect(inspector.snapshot().active).toBe(false);
  inspector.update(mounts);
  inspector.enable(true);
  inspector.update(mounts);
  inspector.update(new Map(mounts));
  inspector.focus("workbench.tools/v1");
  expect(inspector.snapshot().focus).toBe("workbench.tools/v1");
  expect(createInspector().snapshot().active).toBe(false);
  inspector.enable(false);
  inspector.update(mounts);
  expect(inspector.snapshot()).toEqual({ active: false, mounts: new Map() });
  unsubscribe();
  inspector.enable(true);
  expect(inspector.snapshot().focus).toBeUndefined();
  expect(updates).toEqual([true, true, true, false]);
});

test("only the unhandled Cmd/Ctrl + Shift + L chord triggers once", () => {
  const event = {
    metaKey: false,
    ctrlKey: true,
    shiftKey: true,
    code: "KeyL",
    altKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
  };
  expect(shortcut(event)).toBe(true);
  expect(shortcut({ ...event, ctrlKey: false, metaKey: true })).toBe(true);
  for (const change of [
    { code: "KeyP" },
    { ctrlKey: false },
    { shiftKey: false },
    { altKey: true },
    { metaKey: true },
    { isComposing: true },
    { repeat: true },
    { defaultPrevented: true },
  ])
    expect(shortcut({ ...event, ...change })).toBe(false);
});
