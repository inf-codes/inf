import { expect, mock, test } from "bun:test";
import { registerTranslations } from "@inf.codes/i18n";
import {
  type Action,
  type Json,
  mergeState,
  PluginHost,
} from "@inf.codes/plugin-sdk";
import type { ChatService, Turn } from "@inf.codes/plugin-sdk/chat";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatContextMeter, ContextUsage } from "../chat-composer/context-meter";
import composerEn from "../chat-composer/locales/en.json";
import composerRu from "../chat-composer/locales/ru.json";
import {
  blankDraft,
  ComposerContext,
  SavedReply,
  SurfaceContext,
} from "../chats/model";
import { fetchDetails, parseDetails } from "../providers/details";
import { readTurnValue } from "../providers/model";
import { journalReader } from "./details";
import { chatIdentity, useChatView } from "./disclosure";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import { AgentPanel, TurnWidgets, useTurnAgents } from "./subagents";
import { Timeline } from "./turn";

registerTranslations("chat-renderer", { en, ru });
registerTranslations("chat-composer", { en: composerEn, ru: composerRu });

const turn: Turn = {
  id: "turn",
  status: "completed",
  text: "A **custom** response",
  thinking: "",
  choice: { provider: "example", model: "local" },
  tools: ["run1", "run2"].map((id) => ({
    id,
    status: "completed",
    name: "pwd",
  })),
  activities: ["run1", "run2"].flatMap((id): Json[] => [
    { id, kind: "command", text: "pwd", status: "completed" },
    { id, kind: "output", text: "secret output", snapshot: true },
  ]),
  permissions: [],
  subagents: [{ id: "actual", name: "Indexer", status: "completed" }],
  context: { used: 800, limit: 10_000 },
};

function render(current: Turn | undefined, savedText?: string) {
  const state = mergeState({ local: "mac", nodes: {} });
  const dispatch = mock(
    async (_node: string, _action: Action): Promise<Json> => null,
  );
  const service: ChatService = {
    agents: () => [
      { id: "example", name: "Example", available: true, enabled: true },
    ],
    turn: (_, node, id) =>
      node === "mac" && id === "thread" ? current : undefined,
    details: async () => undefined,
    action: (action, payload) => ({ plugin: "example", action, payload }),
  };
  function Status() {
    const agents = useTurnAgents({ state, dispatch });
    const meter = <ChatContextMeter state={state} dispatch={dispatch} />;
    return agents ? <AgentPanel {...agents}>{meter}</AgentPanel> : meter;
  }
  const host = {
    id: "sample",
    chat: service,
    Component: () => (
      <ComposerContext
        value={{
          nodeId: "mac",
          online: true,
          locked: false,
          id: "thread",
          insert() {},
          voiceBusy() {},
          bind: () => () => {},
        }}
      >
        <SurfaceContext
          value={{
            selected: { nodeId: "mac", id: "thread" },
            nodes: ["mac"],
            recording: false,
            draft: blankDraft,
            update() {},
            onSend() {},
          }}
        >
          <SavedReply
            value={
              savedText !== undefined && current
                ? {
                    id: 2,
                    turnId: current.id,
                    role: "assistant",
                    text: savedText,
                    createdAt: 1,
                  }
                : undefined
            }
          >
            <Timeline state={state} dispatch={dispatch} />
          </SavedReply>
          <TurnWidgets state={state} dispatch={dispatch} />
          <Status />
        </SurfaceContext>
      </ComposerContext>
    ),
  };
  const html = renderToStaticMarkup(
    <PluginHost plugins={[host]} state={state} dispatch={dispatch} />,
  );
  expect(dispatch).not.toHaveBeenCalled();
  return html;
}

function legacyIdentity(owner?: string, first?: string, second?: string) {
  const node = (scope?: string) => ({
    online: true,
    snapshot: { revision: 1, plugins: { settings: scope ? { scope } : null } },
  });
  return chatIdentity(
    {
      local: null,
      nodes: { mac: node(owner), one: node(first), two: node(second) },
    },
    "mac",
    "chat",
  );
}

test("legacy owners use a shared group hint only when publishing peers agree", () => {
  const key = (owner?: string, first?: string, second?: string) =>
    legacyIdentity(owner, first, second).key;
  const a = "a".repeat(64);
  const b = "b".repeat(64);
  expect(key(undefined, a, a)).toBe(key(a));
  const c = "c".repeat(64);
  expect(key(undefined, a, b)).not.toBe(key());
  expect(key(undefined, a, c)).not.toBe(key(undefined, b, c));
  expect(key(undefined, a, c)).toBe(key(undefined, c, a));
  expect(key()).toBe(JSON.stringify([null, null, null, "mac", "chat"]));
  expect(key(a, b, b)).toBe(key(a));
  expect(key(undefined, "invalid", b)).toBe(key(b));
  expect(key(a)).not.toBe(key(b));
});

test("rendering a different group without committing it leaves the visible journal usable", async () => {
  const dispatch = mock(async () => ({
    provider: "codex",
    id: "next",
    text: "Fresh reply",
    status: "completed",
  }));
  const visible = journalReader(dispatch, "visible");
  function Background({ scope }: { scope?: string }) {
    const state = mergeState({
      local: null,
      nodes: {
        mac: {
          online: true,
          snapshot: {
            revision: 1,
            plugins: scope ? { settings: { scope } } : {},
          },
        },
      },
    });
    useChatView({ state, dispatch }, "mac", "chat");
    return null;
  }
  // Like a suspended render or a hidden Activity, server rendering never
  // connects layout effects. The in-flight visible view keeps its reader.
  renderToStaticMarkup(<Background scope={"b".repeat(64)} />);
  renderToStaticMarkup(<Background />);
  const next = await fetchDetails(visible.read, "mac", "chat", "next");
  expect(next?.text).toBe("Fresh reply");
  expect(dispatch).toHaveBeenCalledTimes(1);
});

test("replacing a device group retires both queued reads and late replies on the same bridge", async () => {
  const late = Promise.withResolvers<Json>();
  const dispatch = mock(() => late.promise);
  const a = "a".repeat(64);
  const b = "b".repeat(64);
  const c = "c".repeat(64);
  const first = journalReader(dispatch, legacyIdentity(undefined, a, c).scope);
  const pending = ["0", "1", "2", "3"].map((id) =>
    fetchDetails(first.read, "mac", "chat", id),
  );
  await Promise.resolve();
  expect(dispatch).toHaveBeenCalledTimes(3);
  expect(journalReader(dispatch, legacyIdentity(undefined, c, a).scope)).toBe(
    first,
  );
  const second = journalReader(dispatch, legacyIdentity(undefined, b, c).scope);
  expect(journalReader(dispatch, legacyIdentity(undefined, b, c).scope)).toBe(
    second,
  );
  expect(
    journalReader(dispatch, legacyIdentity(undefined, a, c).scope),
  ).not.toBe(first);
  late.resolve({ id: "0", provider: "codex", status: "completed" });
  const results = await Promise.all(pending);
  expect(dispatch).toHaveBeenCalledTimes(3);
  expect(results.every((value) => value === undefined)).toBe(true);
});

test("queued turns explain the local position and distinguish pauses and offline coordination", () => {
  const raw = { provider: "example", id: "turn", status: "queued" };
  for (const [reason, label] of [
    [
      { scope: "global", limit: 0 },
      /во всей группе приостановлены|paused across the group/,
    ],
    [{ scope: "host", limit: 3 }, /Лимит компьютера — 3|Computer limit of 3/],
    [
      { scope: "coordinator", node: "desk" },
      /Ждём подключения desk|Waiting for desk/,
    ],
  ] as const) {
    const queue = { ...reason, position: 2 };
    const html = render(readTurnValue({ ...raw, queue }));
    expect(html).toMatch(/В очереди на mac, № 2|Number 2 in the queue on mac/);
    expect(html).toMatch(label);
    expect(html).not.toMatch(/Повторить|Retry/);
    expect(
      readTurnValue({ ...raw, queue, status: "running" })?.queue,
    ).toBeUndefined();
  }
  const invalid = { scope: "global", limit: -1, position: 2 };
  const fallback = readTurnValue({ ...raw, queue: invalid });
  expect(fallback?.queue).toBeUndefined();
  expect(render(fallback)).toMatch(/В очереди|Queued/);
});

test("live and saved replies keep calls between Markdown fragments despite late results", () => {
  const first = "Сначала **ищу** 🔎";
  const second = "Потом проверю";
  const answer = `${first}${second}Готово`;
  const a = { offset: first.length, order: 1 };
  const b = { offset: first.length + second.length, order: 3 };
  const command = { kind: "command", text: "pwd", status: "completed" };
  const raw = {
    provider: "example",
    id: "turn",
    tools: [
      { id: "a", name: "Shell", status: "completed", position: a },
      { id: "b", name: "Shell", status: "completed", position: b },
    ],
    activities: [
      { ...command, id: "a", position: a },
      { ...command, id: "b", position: b },
      { kind: "output", id: "b", text: "last", position: b },
      { kind: "output", id: "a", text: "first", position: a },
    ],
  };
  const live = readTurnValue({ ...raw, text: answer, status: "running" });
  const saved = parseDetails({ ...raw, text: "", status: "completed" }, "turn");
  for (const html of [render(live), render(saved, answer)]) {
    // The animation renders a second, hidden copy of each label. Count the
    // disclosure buttons rather than the number of copies of their text.
    expect(
      html.match(
        /<strong>ищу<\/strong>|🔎|aria-expanded="false"|Потом проверю|Готово/gu,
      ),
    ).toEqual([
      "<strong>ищу</strong>",
      "🔎",
      'aria-expanded="false"',
      second,
      'aria-expanded="false"',
      "Готово",
    ]);
    expect(html).not.toContain("Shell");
    expect(
      html
        .match(/<button\b[^>]*>[\s\S]*?<\/button>/g)
        ?.filter((row) => row.includes(">pwd<")),
    ).toHaveLength(2);
  }
});

test("standalone tools use the first invocation order alongside detailed results", () => {
  const data = readTurnValue({
    provider: "example",
    id: "turn",
    status: "running",
    text: "ТекстДальше",
    textStart: 50,
    tools: [
      {
        id: "a",
        name: "Read",
        status: "running",
        position: { offset: 55, order: 1 },
      },
      {
        id: "b",
        name: "Shell",
        status: "completed",
        position: { offset: 55, order: 2 },
      },
    ],
    activities: [
      {
        kind: "command",
        id: "c",
        text: "prior",
        position: { offset: 12, order: 0 },
      },
      {
        kind: "command",
        id: "b",
        text: "check",
        position: { offset: 55, order: 2 },
      },
      {
        kind: "result",
        id: "d",
        text: "details",
        title: "Late",
        position: { offset: 55, order: 3 },
      },
    ],
  });
  const html = render(data);
  const positions = [
    ">prior<",
    "Текст",
    ">Read<",
    ">check<",
    ">Late<",
    "Дальше",
  ].map((item) => html.indexOf(item));
  expect(positions).not.toContain(-1);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
});

test("a third-party chat service can supply the renderer without a provider UI", () => {
  const html = render(turn);
  expect(html).toContain("Example");
  expect(html).toContain("<strong>custom</strong>");
  expect(html).toContain("Indexer");
  expect(html).toContain("data-agent-panel");
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("data-context-meter");
  expect(html).not.toContain("message-avatar");
  expect(html).not.toContain("<time");
  expect(html).not.toContain("thumbs-up");
  expect(html).not.toContain("thumbs-down");
  expect(html).not.toContain("Tool calls");
  expect(html).not.toContain("secret output");
  expect(
    html
      .match(/<button\b[^>]*>[\s\S]*?<\/button>/g)
      ?.filter((row) => row.includes(">pwd<")),
  ).toHaveLength(2);
  expect(render(undefined)).toBe("");
});

test("only active, long-running commands appear in the widget with their latest line", () => {
  const command = {
    id: "slow",
    startedAt: Date.now() - 70_000,
    position: { offset: 1, order: 1 },
    text: "bun test",
    output: "first\nlatest\n",
  };
  const read = (status: Turn["status"]) =>
    readTurnValue({
      provider: "example",
      id: "turn",
      status,
      text: "AB",
      runningCommands: [
        command,
        command,
        { ...command, id: "quick", startedAt: Date.now(), text: "pwd" },
        { ...command, id: "malformed", startedAt: -1 },
      ],
    });
  const live = read("running");
  expect(live?.runningCommands).toHaveLength(2);
  const html = render(live);
  expect(html).toContain("1:10");
  expect(html).toContain(">latest<");
  expect(html).not.toContain("first\n");
  expect(html).not.toContain("<code>pwd</code>");
  expect(render(read("completed"))).not.toContain(">latest<");
  expect(render(read("cancelled"))).not.toContain(">latest<");
});

test("context stays separate from activity, with no manufactured percent or subagents", () => {
  const bare = render({ ...turn, context: undefined, subagents: [] });
  expect(bare).not.toContain("data-context-meter");
  expect(bare).not.toContain("data-agent-panel");
  const noLimit = renderToStaticMarkup(<ContextUsage value={{ used: 123 }} />);
  expect(noLimit).toContain("123");
  expect(noLimit).not.toContain(">0%");
  expect(
    renderToStaticMarkup(<ContextUsage value={{ used: 800, limit: 10000 }} />),
  ).toContain("8%");
});
