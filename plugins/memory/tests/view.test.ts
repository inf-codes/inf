import { expect, test } from "bun:test";
import { Registry } from "@inf.codes/ui-runtime";
import { pluginId } from "../contract";
import manifest from "../plugin.json";
import { scopeChoices, scopeLabel } from "../session";
import memory from "../ui";

test("the optional settings page follows enablement for local and connected clients", () => {
  const area = "settings.pages/v1";
  const page = `${pluginId}/settings`;
  const registry = new Registry("host");
  registry.register("host", (ui) => {
    ui.navigation.defineArea(area);
    ui.slots.add("app.root/v1", () => null);
  });
  registry.register(pluginId, memory);
  expect(manifest.requires.slots).toEqual([area]);
  const clients = ["local:desktop", "remote:phone"].map((node) =>
    registry.historyFor(node),
  );
  for (const client of clients) {
    expect(client.get(area).items).toMatchObject([{ label: "Memory", page }]);
    client.open(area, page, {});
    expect(client.get(area).routes).toEqual([{ page, params: {} }]);
  }
  registry.setEnabled(pluginId, false);
  for (const client of clients) {
    expect(client.get(area).items).toHaveLength(0);
    expect(client.get(area).routes).toHaveLength(0);
  }
  registry.setEnabled(pluginId, true);
  for (const client of clients) {
    expect(client.canOpen(area, page)).toBe(true);
    expect(client.get(area).routes).toHaveLength(0);
  }
});

test("duplicate or missing project names remain distinguishable from global memory", () => {
  const choices = scopeChoices([
    { id: "p1", name: "One" },
    { id: "p2", name: "Global" },
    { id: "p3", name: "Repeated" },
    { id: "p4", name: "Repeated" },
  ]);
  expect(scopeLabel(null, choices)).toBe("Global");
  expect(scopeLabel("p1", choices)).toBe("One");
  expect(scopeLabel("p2", choices)).toBe("Global (p2)");
  expect(scopeLabel("p3", choices)).toBe("Repeated (p3)");
  expect(scopeLabel("p4", choices)).toBe("Repeated (p4)");
  expect(scopeLabel("lost-project", choices)).toBe("Project lost-project");
});
