import { expect, mock, test } from "bun:test";
import { i18n, registerTranslations } from "@inf.codes/i18n";
import {
  type Action,
  type Json,
  mergeState,
  PluginHost,
  Slot,
} from "@inf.codes/plugin-sdk";
import type { ModelSelector } from "@inf.codes/plugin-sdk/chat";
import { renderToStaticMarkup } from "react-dom/server";
import composer from "../chat-composer";
import { Composer } from "../chat-composer/composer";
import composerEn from "../chat-composer/locales/en.json";
import composerRu from "../chat-composer/locales/ru.json";
import { PermissionMenu } from "../chat-composer/permission-menu";
import renderer from "../chat-renderer";
import { groupScopes } from "../groups";
import {
  initialHistory,
  NavigationContext,
  navigate,
  type Selection,
} from "../workbench/context";
import editor from "./index";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import {
  blankDraft,
  canSend,
  type Draft,
  draftKey,
  joinPages,
  readPage,
  submitDraft,
} from "./model";

registerTranslations(composer.id, { ru: composerRu, en: composerEn });

registerTranslations(editor.id, { en, ru });

const draft: Draft = {
  text: "  Long\n   title\n  preserved body  ",
  status: "idle",
};
const conversation = { nodeId: "mac", id: "1" };

test("the owning group separates equal chat IDs and new drafts", () => {
  const a = "a".repeat(64);
  const b = "b".repeat(64);
  const node = (scope: string) => ({
    online: true,
    snapshot: { revision: 1, plugins: { settings: { scope } } },
  });
  const view = {
    local: "mac",
    nodes: { mac: node(a), peer: node(b), old: node("legacy") },
  };
  const group = groupScopes(view);
  expect(group("mac")).toBe(a);
  expect(group("peer")).toBe(b);
  expect(["", a, b]).not.toContain(group("old"));
  expect(group("missing")).toBe(group("old"));
  const { old, peer, mac } = view.nodes;
  expect(groupScopes({ ...view, nodes: { peer, old, mac } })("old")).toBe(
    group("old"),
  );
  const phone = { local: null, phoneId: "phone" };
  const agreed = groupScopes({
    ...phone,
    nodes: { old, peer, remote: node(b) },
  });
  expect(agreed("old")).toBe(b);
  expect(agreed("missing")).toBe(b);
  const legacy = { ...phone, nodes: { old } };
  expect(groupScopes(legacy)("old")).not.toBe(
    groupScopes({ ...legacy, phoneId: "other" })("old"),
  );
  expect(draftKey(conversation, a)).not.toBe(draftKey(conversation, b));
  expect(draftKey(null, a)).not.toBe(draftKey(null, b));
  expect(
    draftKey({ ...conversation, subagent: { turnId: "turn", id: "child" } }, b),
  ).toBe(draftKey(conversation, b));
});

test("children are read-only navigation entries and share only the parent's draft", async () => {
  const dispatch = mock(async () => null);
  const child = {
    ...conversation,
    subagent: { turnId: "turn", id: "agent-1" },
  };
  expect(draftKey(child)).toBe(draftKey(conversation));
  expect(await submitDraft(dispatch, "mac", child, draft, () => {})).toBe(
    draft,
  );
  expect(dispatch).not.toHaveBeenCalled();

  const other = { ...child, nodeId: "server" };
  const sibling = { ...child, subagent: { ...child.subagent, id: "agent-2" } };
  const later = {
    ...sibling,
    subagent: { ...sibling.subagent, turnId: "later" },
  };
  const history = [other, conversation, child, sibling, later].reduce(
    (history, entry) => navigate(history, entry),
    initialHistory,
  );
  expect(history.items).toEqual([
    null,
    other,
    conversation,
    child,
    sibling,
    later,
  ]);
  expect(navigate(history, later)).toBe(history);
  expect(navigate(history, -1).cursor).toBe(4);
  expect(navigate(history, { forget: [conversation] })).toEqual({
    items: [null, other, null],
    cursor: 2,
  });
});

test("first send creates on the chosen host, records the identity, then sends unmodified text", async () => {
  const calls: string[] = [];
  const handlers = mock(
    async (target: string, action: Action): Promise<Json> => {
      calls.push(`${target}.${action.action}`);
      if (action.action === "send") return { id: 1, text: draft.text };
      return { id: "1" };
    },
  );
  const result = await submitDraft(handlers, "mac", null, draft, ({ id }) =>
    calls.push(`open.${id}`),
  );
  expect(result).toEqual(blankDraft);
  expect(calls).toEqual(["mac.create", "open.1", "mac.send"]);
  expect(handlers.mock.calls[0][1].payload).toEqual({
    title: "Long title preserved body",
  });
  expect(handlers.mock.calls[1][1].payload).toEqual({
    id: "1",
    text: draft.text,
  });
});

test("a failed second call keeps its new chat and retrying sends only to that chat", async () => {
  const selected: Selection[] = [];
  let attempts = 0;
  const methods: string[] = [];
  const dispatch = async (_target: string, action: Action): Promise<Json> => {
    methods.push(action.action);
    if (action.action === "create") return { id: "1" };
    if (attempts++ === 0) throw "offline";
    return { id: 1, text: draft.text };
  };
  const open = (chat: Selection) => {
    selected.push(chat);
  };
  const failed = await submitDraft(dispatch, "mac", null, draft, open);
  expect(failed).toEqual({ ...draft, status: "failed" });
  expect(selected).toEqual([conversation]);
  const retry = await submitDraft(dispatch, "mac", selected[0], failed, open);
  expect(retry).toEqual(blankDraft);
  expect(methods).toEqual(["create", "send", "send"]);
});

test("missing acknowledgements preserve text and never trigger a blind second call", async () => {
  const created = mock((_selection: Selection) => {});
  const missing = mock(async () => null);
  const noId = await submitDraft(missing, "mac", null, draft, created);
  expect(noId.status).toBe("unknownCreate");
  expect(missing).toHaveBeenCalledTimes(1);
  expect(created).not.toHaveBeenCalled();

  const lost = mock(async (_target: string, action: Action) => {
    if (action.action === "create") return { id: "1" };
    return null;
  });
  const noMessage = await submitDraft(lost, "mac", null, draft, created);
  expect(noMessage).toEqual({ text: draft.text, status: "unknownSend" });
  expect(created).toHaveBeenCalledWith(conversation);
  await submitDraft(lost, "mac", conversation, noMessage, created);
  expect(lost).toHaveBeenCalledTimes(2);
});

test("unknown outcomes require a review, and invalid, offline or misdirected calls never submit", async () => {
  const attempted = mock(async () => {
    throw "outcome_unknown";
  });
  const open = mock(() => {});
  for (const chat of [null, conversation]) {
    const result = await submitDraft(attempted, "mac", chat, draft, open);
    expect(result).toEqual({
      ...draft,
      status: chat ? "unknownSend" : "unknownCreate",
    });
    expect(canSend(result, true)).toBe(false);
    await submitDraft(attempted, "mac", chat, result, open);
  }
  expect(canSend(draft, false)).toBe(false);
  expect(canSend({ text: "🌳".repeat(4096), status: "idle" }, true)).toBe(true);
  for (const invalid of [" ", "x".repeat(4097)]) {
    await submitDraft(
      attempted,
      "mac",
      null,
      { text: invalid, status: "idle" },
      open,
    );
  }
  await submitDraft(attempted, "server", conversation, draft, open);
  expect(attempted).toHaveBeenCalledTimes(2);
  expect(open).not.toHaveBeenCalled();
  expect(draftKey(conversation)).not.toBe(
    draftKey({ nodeId: "other", id: "1" }),
  );
  expect(draftKey(conversation)).not.toBe(draftKey(null));
});

test("the editor provides a working composer and title even when the sidebar is disabled", () => {
  const state = mergeState({
    local: "mac",
    nodes: {
      mac: {
        online: true,
        snapshot: {
          revision: 1,
          plugins: {
            chats: [{ id: "1", title: "<plan>", updatedAt: 123 }],
          },
        },
      },
    },
  });
  const host = {
    id: "workbench",
    Component: () => (
      <>
        <Slot name="editor.toolbar" />
        <Slot name="workbench.tools" />
        <Slot name="editor.content" />
      </>
    ),
  };
  const dispatch = mock(
    async (_target: string, _action: Action): Promise<Json> => null,
  );
  const render = (selected: Selection | null) =>
    renderToStaticMarkup(
      <NavigationContext value={{ selected, select() {}, openSidebar() {} }}>
        <PluginHost
          plugins={[host, editor, composer, renderer]}
          state={state}
          dispatch={dispatch}
        />
      </NavigationContext>,
    );
  expect(render(null)).toContain("inf.codes");
  expect(render(null)).toContain(i18n.t("firstMessage", { ns: composer.id }));
  expect(render(null)).toContain('data-slot="select-trigger"');
  expect(render(null)).not.toContain("<select");
  expect(render(conversation)).toContain("&lt;plan&gt;");
  expect(render(conversation)).toContain(i18n.t("rename", { ns: "chats" }));
  expect(render(conversation)).not.toContain('data-slot="native-select"');
  expect(dispatch).not.toHaveBeenCalled();
});

test("offline and ambiguous sends retain the draft and disable the submission control", () => {
  const render = (online: boolean, value: Draft) =>
    renderToStaticMarkup(
      <Composer
        online={online}
        nodes={["mac"]}
        nodeId="mac"
        draft={value}
        onSend={() => {}}
        update={() => {}}
      />,
    );
  const disabled = /<button(?=[^>]*type="submit")(?=[^>]* disabled="")[^>]*>/;
  for (const [online, status] of [
    [false, "idle"],
    [true, "unknownSend"],
  ] as const) {
    const html = render(online, { text: "<draft>", status });
    expect(html).toContain("&lt;draft&gt;");
    expect(html).toMatch(disabled);
  }
  expect(render(true, draft)).not.toMatch(disabled);
});

test("recording keeps the draft mounted, hides its controls and blocks sending", () => {
  const render = (recording: boolean) =>
    renderToStaticMarkup(
      <Composer
        online
        nodes={["mac"]}
        nodeId="mac"
        draft={draft}
        onSend={() => {}}
        update={() => {}}
        recording={recording}
      />,
    );
  expect(render(true)).toContain("preserved body");
  expect(render(true)).toMatch(/data-prompt-body="" inert=""/);
  expect(render(true)).toMatch(
    /<button(?=[^>]*type="submit")(?=[^>]* disabled="")[^>]*>/,
  );
  expect(render(false)).not.toContain(' inert=""');
  expect(render(false)).toContain('data-prompt-toolbar=""');
  expect(render(false)).toContain('multiple=""');
});

test("permissions require both agent support and a connected controller", () => {
  const setPermissionMode = mock(() => {});
  const selector: ModelSelector = {
    choice: { provider: "codex" },
    providers: [
      {
        id: "codex",
        name: "Codex",
        enabled: true,
        available: true,
        permissionModes: ["accept-edits", "auto", "full"],
      },
    ],
    choose: mock(() => {}),
    load: mock(async () => []),
    setPermissionMode,
  };
  const render = (props: Partial<ModelSelector>, disabled = false) =>
    renderToStaticMarkup(
      <PermissionMenu
        selector={{ ...selector, ...props }}
        disabled={disabled}
      />,
    );
  expect(render({})).toContain('data-permission="accept-edits"');
  expect(render({ permissionMode: "full" })).toContain(
    'data-permission="full"',
  );
  expect(render({ permissionMode: "auto" }, true)).toContain("disabled");
  expect(render({ setPermissionMode: undefined })).toBe("");
  expect(render({ choice: null })).toBe("");
  expect(
    render({ providers: [{ ...selector.providers[0], permissionModes: [] }] }),
  ).toBe("");
  expect(setPermissionMode).not.toHaveBeenCalled();
});

function page(...ids: number[]) {
  return readPage({
    messages: ids.map((id) => ({ id, text: String(id), createdAt: 200 + id })),
    hasMore: ids[0] > 1,
  });
}

test("earlier pages join in order, live refresh deduplicates and a reconnect gap creates a fresh cursor", () => {
  const loaded = joinPages(page(1, 2), page(3, 4));
  expect(loaded).toEqual(page(1, 2, 3, 4));
  expect(joinPages(loaded, page(4, 5))).toEqual(page(1, 2, 3, 4, 5));
  expect(joinPages(loaded, page(9, 10))).toEqual(page(9, 10));
  expect(() => page(1, 3)).toThrow();
  expect(() => page(2, 2)).toThrow();
  expect(() =>
    page(...Array.from({ length: 21 }, (_, index) => index + 1)),
  ).toThrow();
  expect(() => readPage({ messages: [{}], hasMore: true })).toThrow();
});

test("translations for the chat plugin have matching keys and interpolation names", () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(ru).sort());
  for (const key of Object.keys(ru) as (keyof typeof ru)[]) {
    expect(en[key].match(/{{\w+}}/g)).toEqual(ru[key].match(/{{\w+}}/g));
  }
});
