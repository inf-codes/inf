import { expect, test } from "bun:test";
import {
  type Installation,
  mergeState,
  type NetworkView,
  type Plugin,
  settingsPages,
} from "@inf.codes/plugin-sdk";
import { parseEntry } from "@inf.codes/plugin-sdk/catalog";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "../src/App";

const title = { ru: "Пример", en: "Example" };
const Component = () => null;
const page = { id: "display", title, Component };

test("settings pages belong to their plugins and unregister on disable", () => {
  const a: Plugin = { id: "a", Component, settings: [page] };
  const b: Plugin = { id: "b", Component, settings: [page] };
  expect(settingsPages([a, b]).map((p) => p.key)).toEqual([
    "a/display",
    "b/display",
  ]);
  expect(settingsPages([b]).map((p) => p.key)).toEqual(["b/display"]);
  expect(() => settingsPages([{ ...a, settings: [page, page] }])).toThrow(
    "duplicate settings page",
  );
});

function entry(
  id: string,
  revision: number,
  writer: string,
  status: "enabled" | "disabled",
) {
  return {
    manifest: {
      id,
      title: id,
      api: 1,
      version: "1",
      slot: "root",
      methods: [],
      calls: [],
      settings: [{ id: "display", title }],
    },
    status,
    revision,
    writer,
    required: false,
    digest: "a".repeat(64),
  };
}
function fixture() {
  const node = (
    writer: string,
    status: "enabled" | "disabled",
    online = true,
  ) => ({
    online,
    snapshot: {
      revision: 1,
      plugins: { plugins: { sample: entry("sample", 2, writer, status) } },
    },
  });
  return {
    local: "mac",
    nodes: {
      pc: node("pc", "enabled"),
      mac: node("pc", "enabled"),
      old: node("mac", "disabled"),
      tablet: node("pc", "enabled", false),
    },
  } satisfies NetworkView;
}

test("replicated records use revision then writer and prefer local online sources", () => {
  const view = fixture();
  const merged = mergeState(view);
  expect(merged.catalog.get("sample")?.sources).toEqual(["mac", "pc"]);
  view.nodes.old.snapshot.plugins.plugins.sample.revision = 3;
  expect(mergeState(view).catalog.get("sample")?.status).toBe("disabled");
});

test("only valid settings declarations and statuses enter the client registry", () => {
  const valid = entry("example", 1, "mac", "enabled");
  expect(parseEntry("example", valid)).not.toBeNull();
  expect(parseEntry("example", { ...valid, status: ["enabled"] })).toBeNull();
  const settings = valid.manifest.settings;
  expect(
    parseEntry("example", {
      ...valid,
      manifest: { ...valid.manifest, settings: [...settings, ...settings] },
    }),
  ).toBeNull();
  expect(
    parseEntry("example", {
      ...valid,
      manifest: { ...valid.manifest, settings: [{ id: "../x", title }] },
    }),
  ).toBeNull();
});

test("the built-in definition cannot be replaced by a remote catalog", () => {
  const view = fixture();
  const builtin: Installation = {
    ...entry("sample", 0, "", "enabled"),
    required: true,
    sources: [],
    digest: null,
  };
  const saved = mergeState(view, [builtin]).catalog.get("sample");
  expect(saved).toEqual(builtin);
});

test("an enabled UI bundle is added live and a newer disable record unmounts only its component", () => {
  const view = fixture();
  const plugins = [{ id: "always", Component: () => <p>always</p> }];
  const render = () =>
    renderToStaticMarkup(
      <App
        view={view}
        dispatch={async () => null}
        plugins={plugins}
        extension={({ id }) => <p>{id}</p>}
      />,
    );
  expect(render()).toBe("<p>always</p><p>sample</p>");
  view.nodes.old.snapshot.plugins.plugins.sample.revision++;
  expect(render()).toBe("<p>always</p>");
});
