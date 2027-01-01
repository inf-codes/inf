import { expect, test } from "bun:test";
import { Registry } from "@inf.codes/ui-runtime";
import manifest from "../plugin.json";
import view from "../ui";

test("the optional settings page registers and unloads for local and paired computers", () => {
  const area = "settings.pages/v1";
  const page = "inf.dots/settings";
  const ui = new Registry("inf.workbench");
  ui.register("inf.settings", ({ navigation }) => navigation.defineArea(area));
  ui.register(manifest.id, view);
  for (const node of ["local:desktop", "remote:paired"]) {
    const history = ui.historyFor(node);
    expect(history.canOpen(area, page)).toBe(true);
    expect(history.get(area).items).toMatchObject([{ label: "Dots", page }]);
    history.open(area, page, {});
    ui.setEnabled(manifest.id, false);
    expect(history.get(area).routes).toEqual([]);
    expect(history.canOpen(area, page)).toBe(false);
    ui.setEnabled(manifest.id, true);
  }
});

test("the view can start sign-in without vault access or permission to send messages", () => {
  expect(manifest.optional).toBe(true);
  expect(manifest.provider).toMatchObject({
    id: manifest.id,
    optional: true,
    configuredKey: "configured",
  });
  expect(manifest.viewPermissions).toEqual([
    ...["status", "configure", "authorize", "refresh", "history"].map(
      (method) => `rpc:inf.dots/${method}`,
    ),
  ]);
  for (const method of Object.keys(manifest.schemas))
    expect(manifest.methods).toContain(method);
});
