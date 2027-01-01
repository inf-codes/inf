import { expect, test } from "bun:test";
import {
  Client,
  PageOutlet,
  Registry,
  Runtime,
  Slot,
  useArea,
} from "@inf.codes/ui-runtime";
import { Fragment, createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import manifest from "../plugin.json";
import view from "../ui";

const settings = "settings.pages/v1";
const overlay = "workbench.overlay/v1";

function fixture() {
  const client = new Client(async () => {
    throw Error("Unexpected RPC");
  });
  const registry = new Registry("fixture.host");
  registry.register("fixture.host", (ui) => {
    ui.navigation.defineArea(settings);
    ui.slots.add("app.root/v1", function Host() {
      const area = useArea(settings);
      return h(
        Fragment,
        null,
        h("main", null, "Workspace"),
        h(Slot, { name: overlay, context: {} }),
        h(PageOutlet, { area }),
      );
    });
  });
  const render = () => renderToStaticMarkup(h(Runtime, { client, registry }));
  return { registry, history: registry.historyFor(""), render };
}

test("view-only optional plugin adds no workspace markup until explicitly activated", () => {
  expect(manifest.id).toBe("inf.slot-overlay");
  expect(manifest.version).toBe("1.0.1");
  expect(manifest.minAppVersion).toBe("1.3.1");
  expect(manifest.optional).toBe(true);
  expect(manifest.permissions).toEqual([]);
  expect(manifest.requires.slots).toEqual([settings, overlay]);
  const { registry, history, render } = fixture();
  const before = render();
  registry.register(manifest.id, view);
  expect(registry.get(overlay)).toHaveLength(1);
  expect(history.get(settings).items.map(({ label }) => label)).toEqual([
    "Slot Inspector",
  ]);
  expect(render()).toBe(before);
  expect(registry.inspecting()).toBe(false);
  registry.setEnabled(manifest.id, false);
  expect(registry.get(overlay)).toHaveLength(0);
  expect(history.get(settings).items).toHaveLength(0);
  expect(render()).toBe(before);
});

test("actual Settings outlet renders the switch and live copy targets without inspection or RPC", () => {
  const { registry, history, render } = fixture();
  registry.register(manifest.id, view);
  const remove = registry.register("other.plugin", (ui) => {
    ui.slots.add("third.party/v9", () => null);
  });
  const unmount = registry.mount("custom.unclaimed/v2");
  history.open(settings, history.get(settings).items[0].page, {});
  const html = render();
  expect(html).toContain('aria-checked="false"');
  expect(html).toContain('aria-label="Search by slot or owner"');
  expect(html).toContain('aria-label="Copy slot name third.party/v9"');
  expect(html).toContain('aria-label="Copy owner other.plugin"');
  expect(html).toContain('aria-label="Copy slot name custom.unclaimed/v2"');
  expect(html).not.toContain("data-inf-slot-start");
  expect(html).not.toContain("data-slot-highlights");
  remove();
  unmount();
  const refreshed = render();
  expect(refreshed).not.toContain("third.party/v9");
  expect(refreshed).not.toContain("custom.unclaimed/v2");
});
