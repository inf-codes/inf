import { expect, test } from "bun:test";
import {
  Client,
  Registry,
  Runtime,
  Slot,
  type Snapshot,
} from "@inf.codes/ui-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import chatView from "../../chat-view/ui";
import { form } from "../questions";

const chat = {
  id: "chat",
  workspaceId: "workspace",
  title: "Design",
  revision: 1,
};
const layout = {
  header: "Layout",
  question: "Which layout should we use?",
  options: [
    {
      label: "List",
      description: "One row per project.",
      preview: "Hidden until selected",
    },
    { label: "Grid", description: "Two projects per row." },
  ],
};

// Exercise the installed React slot, including the paired-client snapshot path.
// The plugin intentionally contributes no second form or composer controls.
async function render(mobile: boolean) {
  const request = form({
    questions: mobile
      ? [
          {
            ...layout,
            question: "Which layouts should we support?",
            multiSelect: true,
          },
          layout,
        ]
      : [layout],
  });
  const snapshot: Snapshot = {
    identity: { nodeId: "node", networkId: "network", deviceId: "desktop" },
    cursor: 1,
    chats: [chat],
    projects: [],
    workspaces: [],
    messages: [],
    plugins: [],
    turns: [
      {
        id: "turn",
        chatId: chat.id,
        providerId: "fixture.provider",
        status: "waiting_for_input",
        interactionId: "interaction",
        ...request,
      },
    ],
  };
  const client = new Client(async (method, params) => {
    if (method === "network.list")
      return { peers: [{ deviceId: "desktop", role: "node", online: true }] };
    if (mobile)
      expect([method, params.peer, params.method]).toEqual([
        "network.call",
        "desktop",
        "state.snapshot",
      ]);
    else expect(method).toBe("state.snapshot");
    return snapshot;
  }, mobile);
  await client.refresh();
  const registry = new Registry("fixture");
  registry.register("fixture", (ui) =>
    ui.slots.add("app.root/v1", () =>
      createElement(Slot, { name: "chat.questions/v1", context: { chat } }),
    ),
  );
  registry.register("inf.chat-view", chatView);
  return renderToStaticMarkup(createElement(Runtime, { client, registry }));
}

test("the desktop question card offers a custom response and hides previews until selected", async () => {
  const html = await render(false);
  for (const text of [
    layout.question,
    "List",
    "One row per project.",
    "Other response…",
    "Submit response",
    "Stop turn",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("Hidden until selected");
});

test("a paired mobile client sees the same form with multi-select and navigation", async () => {
  const html = await render(true);
  for (const text of [
    "2 questions",
    "Select all that apply",
    "Other response…",
    "Next question",
    "Stop turn",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("Hidden until selected");
});
