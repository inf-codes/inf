import { expect, test } from "bun:test";
import manifest from "../../../plugins/agent-graph/plugin.json";
import graph from "../../../plugins/agent-graph/ui";
import control from "../../../plugins/inf-control/ui";
import { Client, LocalViews, Registry } from "../src";

const pages = "workbench.pages/v1";
const route = `${manifest.id}/graph`;
const actions = "inf-control.actions/v1";

function shell() {
  const registry = new Registry("shell");
  registry.register("shell", (ui) => {
    ui.slots.add("app.root/v1", () => null);
    ui.navigation.defineArea(pages);
    ui.navigation.defineArea("settings.pages/v1");
  });
  return registry;
}

test("updating Inf Control drops its old graph route and preserves the settings page", () => {
  const registry = shell();
  // The slot keys of the signed 1.3.x release must still be replaceable.
  registry.register("inf.inf-control", (ui) => {
    ui.slots.add("workbench.tools/v1", () => null);
    ui.slots.add("workbench.header.actions/v1", () => null);
    ui.slots.add("chat.widgets/v1", () => null);
    ui.pages.register({ area: pages, id: "graph", render: () => null });
    ui.pages.register({
      area: "settings.pages/v1",
      id: "settings",
      render: () => null,
    });
  });
  const history = registry.historyFor("local:desktop");
  history.open(pages, "inf.inf-control/graph", {});
  registry.replace("inf.inf-control", control);
  expect(history.get(pages).mounted).toEqual([]);
  expect(history.canOpen(pages, "inf.inf-control/graph")).toBe(false);
  expect(history.canOpen("settings.pages/v1", "inf.inf-control/settings")).toBe(
    true,
  );
});

test("Agent Graph stays off until the selected computer opts in and never leaks to an older host", async () => {
  const registry = shell();
  const views = new LocalViews(registry, "", async () => []);
  views.register(manifest, graph);
  const history = registry.historyFor("remote:laptop");
  expect(history.canOpen(pages, route)).toBe(false);
  expect(registry.get(actions)).toHaveLength(0);
  const client = new Client(async (_, { peer, method }) => {
    if (method === "state.snapshot")
      return { identity: { nodeId: peer }, viewsRevision: 1 };
    if (method !== "views.list") throw Error("Unexpected request");
    const row = {
      id: manifest.id,
      enabled: true,
      required: false,
      bundled: true,
    };
    return { views: peer === "laptop" ? [row] : [], revision: 1 };
  });
  await client.selectNode("laptop");
  const disconnect = views.connect(client);
  try {
    await views.scan();
    expect(registry.get(actions).map((slot) => slot.id)).toEqual([manifest.id]);
    history.open(pages, route, { taskId: "task" });
    await client.selectNode("legacy");
    expect(registry.get(actions)).toHaveLength(0);
    await views.scan();
    expect(registry.historyFor("remote:legacy").canOpen(pages, route)).toBe(
      false,
    );
    expect(history.get(pages).mounted).toEqual([]);
    await client.selectNode("laptop");
    await views.scan();
    expect(history.canOpen(pages, route)).toBe(true);
    expect(history.get(pages).mounted).toEqual([]);
  } finally {
    disconnect();
  }
});
