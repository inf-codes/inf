import { expect, test } from "bun:test";
import { Registry } from "@inf.codes/ui-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseDraft } from "../limits";
import manifest from "../plugin.json";
import view, { LimitForm } from "../ui";

test("the optional settings page is available on both local and remote nodes", () => {
  const registry = new Registry("shell");
  const area = "settings.pages/v1";
  registry.register("shell", (ui) => {
    ui.slots.add("app.root/v1", () => null);
    ui.navigation.defineArea(area);
  });
  registry.register(manifest.id, view);
  const histories = ["local:desktop", "remote:paired"].map((id) =>
    registry.historyFor(id),
  );
  for (const history of histories) {
    const [item] = history.get(area).items;
    expect(item.label).toBe("Concurrency Limit");
    history.open(area, item.page, {});
    expect(history.get(area).routes).toHaveLength(1);
  }
  registry.setEnabled(manifest.id, false);
  for (const history of histories) {
    expect(history.get(area).items).toHaveLength(0);
    expect(history.get(area).routes).toHaveLength(0);
  }
});

test("the form displays only the selected host's override and supports a numeric keyboard", () => {
  for (const limit of [null, 8]) {
    const html = renderToStaticMarkup(
      createElement(LimitForm, {
        computer: "Studio <A>",
        settings: { limit, overallLimit: 100, revision: 3 },
        save: async () => {
          throw Error("Unexpected save");
        },
      }),
    );
    expect(html).toContain("Studio &lt;A&gt;");
    expect(html).toContain("Host limit");
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain('placeholder="Auto"');
    expect(html).toContain(`value="${limit ?? ""}"`);
    expect(html).toContain("Save limit");
    expect(html.match(/<input\b/g)).toHaveLength(1);
    expect(html).not.toContain("Overall limit");
  }
});

test("only an empty draft restores Auto, and invalid numbers never become defaults", () => {
  expect(parseDraft("")).toBeNull();
  expect(parseDraft("   ")).toBeNull();
  expect(parseDraft(" 01 ")).toBe(1);
  expect(parseDraft("10000")).toBe(10_000);
  for (const raw of [
    "0",
    "00",
    "-1",
    "+2",
    "1.5",
    "1e2",
    "1 2",
    "10001",
    "abc",
  ]) {
    expect(parseDraft(raw)).toBeUndefined();
  }
});
