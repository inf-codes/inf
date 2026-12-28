import { expect, mock, test } from "bun:test";
import { i18n, registerTranslations } from "@inf.codes/i18n";
import {
  mergeState,
  type Plugin,
  PluginHost,
  Slot,
} from "@inf.codes/plugin-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { official } from "../index";
import { metadata } from "../plugins/catalog";
import limits from "../provider-limits";
import en from "../provider-limits/locales/en.json";
import ru from "../provider-limits/locales/ru.json";
import { NavigationContext } from "../workbench/context";
import chatList from "./index";

registerTranslations(limits.id, { en, ru });

const slot = "chat-list.footer";
const body = mock(() => <button type="button">Full-width action</button>);

function render(plugins: Plugin[]) {
  const root = {
    id: "workbench",
    inspectSlots: true,
    Component: () => <Slot name="primarySidebar" />,
  };
  const state = mergeState({ local: null, nodes: {} }, official);
  const catalog = new Map(state.catalog);
  catalog.set("external", {
    ...official[0],
    status: "enabled",
    manifest: { ...official[0].manifest, id: "external", slot },
    digest: "a".repeat(64),
  });

  const html = renderToStaticMarkup(
    <NavigationContext
      value={{ selected: null, select() {}, openSidebar() {} }}
    >
      <PluginHost
        state={{ ...state, catalog }}
        dispatch={async () => null}
        plugins={[root, chatList, ...plugins]}
      />
    </NavigationContext>,
  );
  return html
    .split(`data-inf-slot="${slot}"`)[1]
    ?.split(`data-inf-end="${slot}"`)[0];
}

const excluded = ["external", "slot-overlay", "missing"].map((id) => ({
  id,
  slot,
  Component: body,
}));

test("the sidebar skips external, disabled and unregistered actions without reserving a bar", () => {
  for (const plugins of [[], excluded]) {
    const html = render(plugins);
    expect(html).toContain('data-builtin=""');
    expect(html).not.toContain("data-chat-list-actions");
    expect(html).not.toContain("<button");
  }
  expect(body).not.toHaveBeenCalled();
});

test("primary and secondary contributions get one named catalog icon each and no inline plugin UI", () => {
  const project = official.find(({ manifest }) => manifest.id === "projects");
  if (!project) throw Error("Missing projects plugin");
  const sibling = {
    id: project.manifest.id,
    slot: "elsewhere",
    Component: body,
    contributions: { [slot]: body },
  };
  const html = render([limits, ...excluded, sibling]);
  expect(html).toContain('data-contributors="provider-limits projects"');
  expect(html).toContain(`aria-label="${i18n.t("short", { ns: limits.id })}"`);
  expect(html).toContain(
    `aria-label="${metadata(project, i18n.language).title}"`,
  );
  expect(html?.match(/<button /g)).toHaveLength(2);
  expect(html?.match(/<svg /g)).toHaveLength(2);
  expect(html).toContain('data-icon="chart-pie-slice"');
  expect(html).toContain('data-icon="folder-open"');
  expect(
    html?.match(
      /<button [^>]+><svg [^>]+aria-hidden="true"[^>]*>.*?<\/svg><\/button>/g,
    ),
  ).toHaveLength(2);
  expect(body).not.toHaveBeenCalled();
});
