import { expect, mock, test } from "bun:test";
import {
  type Action,
  collection,
  createStateSource,
  type Json,
  mergeState,
  type NetworkView,
  type Plugin,
  type PluginContext,
  PluginSlot,
  Slot,
} from "@inf.codes/plugin-sdk";
import { Button } from "@inf.codes/ui/components/button";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "../src/App";

const view: NetworkView = {
  local: "mac",
  nodes: {
    mac: {
      online: true,
      snapshot: {
        revision: 19,
        plugins: { chats: [{ id: "1", title: "First" }] },
      },
    },
    server: {
      online: true,
      snapshot: {
        revision: 1,
        plugins: { chats: [{ id: "1", title: "Second" }] },
      },
    },
    laptop: { online: false, snapshot: null },
  },
};
const dispatch = mock(async (_target: string, _action: Action) => null);
function rows(context: PluginContext) {
  return collection(context, "chats", (items: Json) =>
    Array.isArray(items) ? (items as { id: string; title: string }[]) : [],
  );
}

function render(plugins: Plugin[]) {
  return renderToStaticMarkup(
    <App view={view} dispatch={dispatch} plugins={plugins} />,
  );
}

test("no plugin means no visible shell, even when the network has data", () => {
  expect(render([])).toBe("");
  expect(
    render([{ id: "hidden", slot: "toolbar", Component: () => "hidden" }]),
  ).toBe("");
});

test("plugin slots are local to the owner, support siblings and stop cycles", () => {
  const host: Plugin = {
    id: "host",
    Component: () => (
      <section>
        <PluginSlot name="details" />
      </section>
    ),
  };
  const first: Plugin = {
    id: "first",
    slot: "host.details",
    Component: () => (
      <div>
        One
        <PluginSlot name="details" />
      </div>
    ),
  };
  const second: Plugin = {
    id: "second",
    slot: "host.details",
    Component: () => <p>Two</p>,
  };
  const nested: Plugin = {
    id: "nested",
    slot: "first.details",
    Component: () => (
      <>
        Three
        <Slot name="host.details" />
      </>
    ),
  };
  expect(render([host, first, second, nested])).toBe(
    "<section><div>OneThree</div><p>Two</p></section>",
  );
  expect(render([host, nested])).toBe("<section></section>");
  expect(render([first, second, nested])).toBe("");
});

test("plugins own all markup and can insert other plugins without recursive slots", () => {
  const toolbar: Plugin = {
    id: "toolbar",
    Component: () => <Slot name="actions" />,
  };
  const button: Plugin = {
    id: "button",
    slot: "actions",
    Component: (context) => (
      <Button>
        {rows(context).length} chats
        <Slot name="root" />
      </Button>
    ),
  };
  const html = render([toolbar, button]);
  expect(html).toContain('data-slot="button"');
  expect(html).toContain("2 chats");
  expect(() => render([toolbar, toolbar])).toThrow("duplicate plugin ID");
});

test("two chats with the same local ID keep independent keys and call the right server", async () => {
  const [first, second] = rows({ state: mergeState(view), dispatch });
  expect(first.key).not.toEqual(second.key);
  await second.call("rename", { id: second.item.id, title: "Changed" });
  expect(dispatch).toHaveBeenLastCalledWith("server", {
    plugin: "chats",
    action: "rename",
    payload: { id: "1", title: "Changed" },
  });
});

test("an offline source stays identifiable and a fresh snapshot replaces old rows", () => {
  const updated = structuredClone(view);
  updated.nodes.mac.online = false;
  updated.nodes.server.snapshot = { revision: 0, plugins: { chats: [] } };
  const list = rows({ state: mergeState(updated), dispatch });
  expect(list).toHaveLength(1);
  expect(list[0].online).toBe(false);
  expect(list[0].nodeId).toBe("mac");
});

test("fresh wire objects preserve identity only for unchanged data", () => {
  const source = createStateSource();
  const changed = mock(() => {});
  const stop = source.subscribe(changed);
  source.publish(view);
  const original = source.getSnapshot();
  source.publish(structuredClone(view));
  expect(source.getSnapshot()).toBe(original);
  expect(changed).toHaveBeenCalledTimes(1);

  const next = structuredClone(view);
  next.nodes.mac.snapshot = {
    revision: 20,
    plugins: { ...next.nodes.mac.snapshot?.plugins, providers: { turns: {} } },
  };
  source.publish(next);
  const live = source.getSnapshot();
  expect(live).toEqual(mergeState(next));
  expect(live.catalog).toBe(original.catalog);
  expect(live.nodes.server).toBe(original.nodes.server);
  expect(live.nodes.mac.snapshot?.plugins.chats).toBe(
    original.nodes.mac.snapshot?.plugins.chats,
  );
  expect(live.plugins.get("chats")?.[0].revision).toBe(20);
  expect(original.nodes.mac.snapshot?.revision).toBe(19);
  expect(next.nodes.mac.snapshot.plugins.chats).not.toBe(
    original.nodes.mac.snapshot?.plugins.chats,
  );
  stop();

  for (const revision of [20, 0]) {
    const replacement = structuredClone(next);
    replacement.nodes.mac.snapshot = {
      revision,
      plugins: { chats: [{ id: "1", title: String(revision) }] },
    };
    source.publish(replacement);
    expect(source.getSnapshot()).toEqual(mergeState(replacement));
  }
  expect(changed).toHaveBeenCalledTimes(2);
});

test("reordering identical owners preserves each branch and updates source order", () => {
  const source = createStateSource();
  source.publish(view);
  const first = source.getSnapshot();
  const { mac, server, laptop } = structuredClone(view.nodes);
  const reordered = { ...view, nodes: { server, mac, laptop } };
  source.publish(reordered);
  const next = source.getSnapshot();
  expect(next.nodes.mac).toBe(first.nodes.mac);
  expect(next.nodes.server).toBe(first.nodes.server);
  expect(next.plugins.get("chats")?.map((row) => row.nodeId)).toEqual([
    "server",
    "mac",
  ]);
  expect(next).toEqual(mergeState(reordered));
});

test("publishing reused wire objects cannot modify a previous snapshot", () => {
  const source = createStateSource();
  const library: Record<string, Json> = {};
  const input = {
    local: "mac",
    nodes: {
      mac: {
        online: true,
        snapshot: {
          revision: 1,
          plugins: { settings: { themes: library } },
        },
      },
    },
  };
  source.publish(input);
  const first = source.getSnapshot();
  const theme = { name: "Plum" };
  library.plum = theme;
  input.nodes.mac.snapshot.revision++;
  source.publish(input);
  const second = source.getSnapshot();
  theme.name = "Clay";
  source.publish(input);
  const settings = (state: ReturnType<typeof source.getSnapshot>) =>
    state.nodes.mac.snapshot?.plugins.settings;
  expect(settings(first)).toEqual({ themes: {} });
  expect(settings(second)).toEqual({ themes: { plum: { name: "Plum" } } });
  expect(settings(source.getSnapshot())).toEqual({ themes: { plum: theme } });
});
