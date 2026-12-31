import { expect, test } from "bun:test";
import { Registry } from "@inf.codes/ui-runtime";
import manifest from "../plugin.json";
import view from "../ui";

test("the settings page is available on desktop and a paired device only while MCP is enabled", () => {
  const registry = new Registry("inf.workbench");
  const area = "settings.pages/v1";
  registry.register("inf.settings", (ui) => ui.navigation.defineArea(area));
  registry.register(manifest.id, view);
  const clients = [
    registry.historyFor("local:fixture"),
    registry.historyFor("paired:fixture"),
  ];
  const page = "inf.mcp/settings";
  for (const history of clients) {
    expect(history.get(area).items).toMatchObject([{ label: "MCP", page }]);
    history.open(area, page, {});
    expect(history.canOpen(area, page)).toBe(true);
  }
  registry.setEnabled(manifest.id, false);
  for (const history of clients) {
    expect(history.get(area)).toEqual({ items: [], routes: [], mounted: [] });
    expect(history.canOpen(area, page)).toBe(false);
  }
});
