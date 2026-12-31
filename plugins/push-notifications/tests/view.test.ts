import { expect, test } from "bun:test";
import { Registry } from "@inf.codes/ui-runtime";
import manifest from "../plugin.json";
import view from "../ui";

test("the public UI registry mounts settings, a chat action and the overlay only while enabled", () => {
  const registry = new Registry("workbench");
  const area = "settings.pages/v1";
  registry.register("workbench", (ui) => {
    ui.navigation.defineArea(area);
    ui.slots.add("app.root/v1", () => null);
  });
  const panels = ["local:node", "remote:node"].map((name) =>
    registry.historyFor(name),
  );
  registry.register(manifest.id, view);
  for (const panel of panels) {
    const [item] = panel.get(area).items;
    expect(item.label).toBe("Push Notifications");
    expect(panel.canOpen(area, item.page)).toBe(true);
    panel.open(area, item.page, {});
  }
  for (const name of ["workbench.overlay/v1", "workbench.header.actions/v1"]) {
    expect(registry.get(name).map((row) => row.id)).toEqual([manifest.id]);
  }
  registry.setEnabled(manifest.id, false);
  expect(registry.get("workbench.overlay/v1")).toHaveLength(0);
  expect(registry.get("workbench.header.actions/v1")).toHaveLength(0);
  for (const panel of panels)
    expect(panel.get(area)).toEqual({ items: [], routes: [], mounted: [] });
});
