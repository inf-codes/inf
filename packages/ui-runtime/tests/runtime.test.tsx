import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import list from "../../../plugins/chat-list/ui";
import timeline from "../../../plugins/chat-view/ui";
import composer from "../../../plugins/composer/ui";
import workbench from "../../../plugins/workbench/ui";
import policy from "../distribution.json";
import {
  Client,
  defineView,
  Registry,
  Runtime,
  Slot,
  type Snapshot,
} from "../src";

const initial: Snapshot = {
  identity: { deviceId: "device", networkId: "network", nodeId: "node" },
  projects: [],
  workspaces: [],
  chats: [],
  messages: [],
  turns: [],
  plugins: [],
  cursor: 0,
};

function registryWith(shell = workbench) {
  const registry = new Registry(policy.root);
  registry.register(policy.root, shell);
  registry.register("inf.chat-list", list);
  registry.register("inf.chat-view", timeline);
  registry.register("inf.composer", composer);
  return registry;
}

test("the configured root is mandatory and another plugin cannot claim it", () => {
  const registry = new Registry(policy.root);
  const client = new Client(async () => initial);
  expect(() =>
    renderToStaticMarkup(<Runtime registry={registry} client={client} />),
  ).toThrow("Missing required root");
  expect(() => registry.register("external", workbench)).toThrow(
    "root slot belongs",
  );
  registry.register(policy.root, workbench);
  expect(() => registry.register(policy.root, workbench)).toThrow(
    "Duplicate UI plugin",
  );
});

test("a replacement shell composes the same independent plugins over the same state", async () => {
  const chat = {
    id: "c",
    workspaceId: "w",
    title: "Refactor core",
    revision: 1,
  };
  const client = new Client(async () => ({
    ...initial,
    projects: [{ id: "p", name: "Code", path: "/git" }],
    workspaces: [{ id: "w", projectId: "p", path: "/git" }],
    chats: [chat],
    messages: [
      {
        id: "m",
        chatId: "c",
        turnId: "t",
        role: "user",
        text: "Hello <script>",
      },
    ],
    turns: [
      {
        id: "t",
        chatId: "c",
        status: "waiting_for_input",
        question: "Continue?",
        interactionId: "i",
      },
    ],
  }));
  await client.refresh();
  const replacement = defineView((ui) =>
    ui.slots.add("app.root/v1", () => (
      <main>
        <h1>Alternative</h1>
        <Slot name="workbench.main/v1" context={{ chat }} />
        <Slot name="workbench.sidebar/v1" context={{ chat }} />
      </main>
    )),
  );
  for (const shell of [workbench, replacement]) {
    const registry = registryWith(shell);
    registry.register(
      "extra",
      defineView((ui) => {
        ui.slots.add(
          "chat-list.row.actions/v1",
          ({ chat }: { chat: { id: string } }) => (
            <button type="button">Pin {chat.id}</button>
          ),
        );
        ui.slots.add("composer.actions/v1", () => (
          <button type="button">Add file</button>
        ));
      }),
    );
    const html = renderToStaticMarkup(
      <Runtime registry={registry} client={client} />,
    );
    expect(html.includes("<h1>Alternative")).toBe(shell === replacement);
    for (const text of [
      "Refactor core",
      "Hello &lt;script&gt;",
      "Continue?",
      "Send reply",
      "Stop",
      "Pin c",
      "Add file",
    ]) {
      expect(html).toContain(text);
    }
  }
});

test("empty profile has no fabricated chats, providers or projects", async () => {
  const client = new Client(async () => initial);
  await client.refresh();
  const html = renderToStaticMarkup(
    <Runtime registry={registryWith()} client={client} />,
  );
  expect(html).toContain("Open repository");
  expect(html).toContain("Message composer");
  expect(initial.chats).toEqual([]);
  expect(html).not.toContain("Local echo");
});

test("polling uses the latest cursor and recovers without replaying commands", async () => {
  const calls: unknown[] = [];
  let online = true;
  let cursor = 1;
  const client = new Client(async (method, params) => {
    calls.push([method, params]);
    if (!online) throw { code: "unavailable", message: "Disconnected" };
    if (method === "events.list")
      return params.after === cursor ? [] : [{ seq: cursor }];
    if (method === "plugin.call") return "sent";
    return { ...initial, cursor };
  });
  const updates: (number | undefined)[] = [];
  const stop = client.subscribe(() =>
    updates.push(client.getSnapshot().state?.cursor),
  );
  await client.refresh(true);
  await client.refresh(true);
  expect(updates).toEqual([1]);
  cursor = 2;
  await Promise.all([client.refresh(true), client.refresh(true)]);
  expect(updates).toEqual([1, 2]);
  expect(calls.at(-1)).toEqual(["events.list", { after: 2 }]);
  online = false;
  await client.refresh(true);
  expect(client.getSnapshot().state?.cursor).toBe(2);
  expect(client.getSnapshot().error).toBe("Disconnected");
  online = true;
  cursor = 3;
  await client.refresh(true);
  expect(client.getSnapshot().error).toBeNull();
  expect(updates).toEqual([1, 2, 2, 3]);
  stop();
  expect(await client.plugin("package", "send", { text: "hey" })).toBe("sent");
  expect(calls.slice(-2)).toEqual([
    [
      "plugin.call",
      { plugin: "package", method: "send", params: { text: "hey" } },
    ],
    ["state.snapshot", {}],
  ]);
  expect(updates).toHaveLength(4);
});

test("replace publishes all slots together and preserves siblings and unrelated snapshot identities", () => {
  const registry = new Registry("shell");
  const client = new Client(async () => initial);
  registry.register("shell", ({ slots }) => {
    slots.add("app.root/v1", () => (
      <>
        <Slot name="list" context={{}} />
        <Slot name="editor" context={{}} />
        <Slot name="settings" context={{}} />
      </>
    ));
  });
  const panels = (label: string) =>
    defineView(({ slots }) => {
      slots.add("list", () => <b>{label}</b>);
      slots.add("settings", () => <i>{label}</i>);
    });
  registry.register("chats", panels("before"));
  registry.register("pins", ({ slots }) => slots.add("list", () => <u>pin</u>));
  registry.register("draft", ({ slots }) =>
    slots.add("editor", () => <input defaultValue="draft" />),
  );
  const [chats, pins] = registry.get("list");
  const editor = registry.get("editor");
  const shell = registry.get("app.root/v1");
  const empty = registry.get("unused");
  const renders: string[] = [];
  const stop = registry.subscribe(() => {
    renders.push(
      renderToStaticMarkup(<Runtime registry={registry} client={client} />),
    );
  });
  const rollback = registry.replace("chats", panels("after"));
  expect(renders).toEqual([
    '<b>after</b><u>pin</u><input value="draft"/><i>after</i>',
  ]);
  expect(registry.get("list")[0].key).not.toBe(chats.key);
  expect(registry.get("list")[1]).toBe(pins);
  expect(registry.get("editor")).toBe(editor);
  expect(registry.get("app.root/v1")).toBe(shell);
  expect(registry.get("unused")).toBe(empty);
  rollback();
  rollback();
  expect(renders).toHaveLength(2);
  expect(renders[1]).toContain("<b>before</b>");
  expect(renders[1]).toContain("<i>before</i>");
  expect(registry.get("list")[0]).toBe(chats);
  expect(registry.get("editor")).toBe(editor);
  stop();
});

test("setup failure, invalid slot changes and root takeover leave the active UI intact", () => {
  const registry = registryWith();
  const current = registry.get("workbench.sidebar/v1");
  const root = registry.get("app.root/v1");
  let updates = 0;
  registry.subscribe(() => {
    updates++;
  });
  expect(() => registry.replace("missing", list)).toThrow("Unknown UI plugin");
  expect(() =>
    registry.replace("inf.chat-list", ({ slots }) => {
      slots.add("workbench.sidebar/v1", () => null);
      throw Error("setup failed");
    }),
  ).toThrow("setup failed");
  expect(() =>
    registry.replace("inf.chat-list", ({ slots }) => {
      slots.add("workbench.sidebar/v1", () => null);
    }),
  ).toThrow("same slots");
  expect(() =>
    registry.replace("inf.chat-list", ({ slots }) => {
      slots.add("workbench.sidebar/v1", () => null);
      slots.add("hijack", () => null);
    }),
  ).toThrow("same slots");
  expect(() => registry.replace(policy.root, list)).toThrow(
    "Missing required root",
  );
  expect(() => registry.replace("inf.chat-list", workbench)).toThrow(
    "root slot belongs",
  );
  expect(registry.get("app.root/v1")).toBe(root);
  expect(registry.get("workbench.sidebar/v1")).toBe(current);
  expect(registry.get("hijack")).toHaveLength(0);
  expect(updates).toBe(0);
});

test("rollback ignores superseded installations and stale render errors", () => {
  const registry = registryWith();
  const first = registry.replace("inf.chat-list", list);
  const old = registry.get("workbench.sidebar/v1");
  const undo = registry.replace("inf.chat-list", list);
  const active = registry.get("workbench.sidebar/v1");
  const sibling = registry.get("workbench.blank/v1");
  first();
  expect(registry.get("workbench.sidebar/v1")).toBe(active);
  const errors: string[] = [];
  registry.onRenderError = (id) => {
    errors.push(id);
    undo();
  };
  registry.reportRenderError("workbench.sidebar/v1", old[0]);
  expect(errors).toHaveLength(0);
  registry.reportRenderError("workbench.sidebar/v1", active[0]);
  registry.reportRenderError("workbench.blank/v1", sibling[0]);
  expect(errors).toEqual(["inf.chat-list"]);
  expect(registry.get("workbench.sidebar/v1")[0]).toBe(old[0]);
  // An unsuccessful recovery must not trigger another attempt each render.
  registry.reportRenderError("workbench.sidebar/v1", old[0]);
  registry.reportRenderError("workbench.sidebar/v1", old[0]);
  expect(errors).toHaveLength(2);
});
