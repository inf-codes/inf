import { expect, mock, test } from "bun:test";
import { i18n, registerTranslations } from "@inf.codes/i18n";
import {
  type Action,
  createStateSource,
  type Json,
  mergeState,
  type NetworkView,
  PluginHost,
  Slot,
  settingsPages,
} from "@inf.codes/plugin-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import {
  accessSettingsSnapshot,
  accessSnapshot,
  activeSnapshot,
  automationSnapshot,
  controlSnapshot,
  deviceSnapshot,
  groupSnapshot,
  replySnapshot,
  summarySnapshot,
} from "../binding";
import { Submit } from "../chat-composer/controls";
import composerEn from "../chat-composer/locales/en.json";
import composerRu from "../chat-composer/locales/ru.json";
import { searchModels } from "../chat-composer/models";
import rendererEn from "../chat-renderer/locales/en.json";
import rendererRu from "../chat-renderer/locales/ru.json";
import { Timeline } from "../chat-renderer/turn";
import {
  blankDraft,
  ComposerContext,
  LastReply,
  readPage,
  submitDraft,
} from "../chats/model";
import { selection } from "./composer";
import plugin from "./index";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import {
  mode,
  readChoice,
  readModels,
  readProviders,
  readTurn,
  sendAction,
  turnAction,
} from "./model";
import { agentList } from "./presentation";
import { ProviderSettings } from "./settings";

registerTranslations("chat-renderer", { en: rendererEn, ru: rendererRu });
registerTranslations("chat-composer", { en: composerEn, ru: composerRu });

registerTranslations(plugin.id, { en, ru });
const choice = {
  provider: "codex",
  model: "gpt-test",
  effort: "high",
  serviceTier: "fast",
};
const local = {
  id: "codex",
  kind: "codex" as const,
  name: "Codex",
  bridge: true,
  available: true,
  enabled: true,
};
const remote = {
  id: "acp-agent",
  kind: "acp" as const,
  name: "Remote ACP",
  bridge: false,
  available: true,
  enabled: true,
};
const turn = {
  id: "turn-1",
  ...choice,
  status: "waiting",
  text: "Streaming <data>",
  thinking: "Summary",
  tools: [{ id: "1", name: "Read file", status: "running" }],
  permissions: [{ id: "p1", tool: "Edit", description: "Edit <draft>?" }],
  usage: { input: 120, output: 12 },
};
function host(
  provider: typeof local | typeof remote,
  turn: Json,
  online = true,
) {
  return {
    online,
    snapshot: {
      revision: 1,
      plugins: { providers: { items: [provider], turns: { "42": turn } } },
    },
  };
}
function fixture(value: Json = turn, online = true) {
  return mergeState({
    local: "mac",
    nodes: {
      mac: host(local, value, online),
      server: host(remote, {
        ...turn,
        id: "remote",
        provider: remote.id,
        status: "running",
      }),
    },
  });
}

test("live replies follow exactly one node and turn, while controls still see status changes", () => {
  const source = createStateSource();
  const publish = (mac: Json, server: Json = turn, online = true) =>
    source.publish({
      local: "mac",
      nodes: {
        mac: host(local, mac, online),
        server: host(remote, server),
      },
    });
  publish(turn);
  const controls = controlSnapshot(source);
  const devices = deviceSnapshot(source);
  const open = replySnapshot(source, "mac", "42");
  const saved = replySnapshot(source, "mac", "42", "old");
  const first = controls();
  for (const read of [devices, open, saved]) expect(read()).toBe(first);

  const streamed = { ...turn, text: "partial", textStart: 2, thinking: "step" };
  publish(turn, streamed);
  expect(open()).toBe(first);
  expect(controls()).toBe(first);
  publish(streamed);
  expect(readTurn(open(), "mac", "42")?.text).toBe("partial");
  for (const read of [controls, devices, saved]) expect(read()).toBe(first);
  const resumed = replySnapshot(source, "mac", "42");
  expect(resumed()).toBe(source.getSnapshot());

  expect(readTurn(open(), "mac", "42")?.responseFormat).toBeUndefined();
  expect(agentList(readProviders(open(), "mac"))[0].responseFormat).toBe(
    "codex",
  );
  expect(agentList(readProviders(open(), "server"))[0].responseFormat).toBe(
    "standard",
  );
  for (const providerKind of ["codex", "acp"] as const) {
    publish({ ...streamed, providerKind });
    expect(controls()).toBe(source.getSnapshot());
    expect(readTurn(open(), "mac", "42")?.responseFormat).toBe(
      providerKind === "codex" ? "codex" : "standard",
    );
  }
  const changes: Record<string, Json>[] = [
    { status: "running" },
    { tools: [] },
    { permissions: [] },
    { question: { id: "q" } },
    { context: { used: 2, limit: 20 } },
    { usage: { input: 20, output: 1 } },
  ];
  for (const change of changes) {
    publish({ ...streamed, ...change });
    expect(controls()).toBe(source.getSnapshot());
    expect(open()).toBe(source.getSnapshot());
    expect(saved()).toBe(first);
    expect(devices()).toBe(first);
  }
  publish({ ...turn, id: "old" });
  expect(saved()).toBe(source.getSnapshot());
  publish(turn, turn, false);
  expect(devices().nodes.mac.online).toBe(false);
  expect(controls().nodes.mac.online).toBe(false);
});

test("connection tokens track individual owners between React commits", () => {
  const source = createStateSource();
  const mac = host(local, turn);
  const peer = host(remote, turn);
  const publish = (nodes: NetworkView["nodes"]) =>
    source.publish({ local: null, nodes });
  publish({ mac, peer });
  const owner = source.connection("mac");
  const neighbor = source.connection("peer");
  expect(owner).toBeDefined();
  expect(neighbor).not.toBe(owner);
  publish({
    mac,
    peer: {
      ...peer,
      snapshot: {
        ...peer.snapshot,
        plugins: { ...peer.snapshot.plugins, plugins: { enabled: [] } },
      },
    },
  });
  expect(source.connection("mac")).toBe(owner);
  expect(source.connection("peer")).toBe(neighbor);
  publish({ peer: { ...peer, online: false }, mac });
  publish({ peer, mac: host(local, { ...turn, text: "Another token" }) });
  expect(source.connection("mac")).toBe(owner);
  expect(source.connection("peer")).not.toBe(neighbor);
  publish({ mac: { ...mac, online: false }, peer });
  publish({ mac, peer });
  const reconnected = source.connection("mac");
  expect(reconnected).not.toBe(owner);
  publish({ peer });
  expect(source.connection("mac")).toBeUndefined();
  publish({ mac, peer });
  expect(source.connection("mac")).not.toBe(reconnected);
});

test("task and chat bindings see group identity even with identical owner revisions", () => {
  for (const owner of [true, false]) {
    const source = createStateSource();
    const publish = (group: string, value: Json, version = 1) => {
      const settings = { scope: group.repeat(64) };
      source.publish({
        local: null,
        phoneId: "phone",
        nodes: {
          mac: {
            online: true,
            snapshot: {
              revision: 1,
              plugins: {
                settings: owner ? settings : null,
                providers: { items: [local], turns: { "42": value } },
                automations: { revision: version },
              },
            },
          },
          peer: {
            online: true,
            snapshot: { revision: 1, plugins: { settings } },
          },
        },
      });
    };
    const controls = controlSnapshot(source);
    const tasks = automationSnapshot(source);
    const groups = groupSnapshot(source);
    const active = activeSnapshot(source, "mac", "42");
    const summary = summarySnapshot(source);
    const widget = accessSnapshot(source, "mac");
    const settings = accessSettingsSnapshot(source);
    const readers = [tasks, groups, active, summary, widget, settings];
    publish("a", turn);
    const first = source.getSnapshot();
    for (const read of readers) expect(read()).toBe(first);
    expect(controls()).toBe(first);
    const data = { ...turn, text: "Next", usage: { input: 20, output: 1 } };
    publish("a", data);
    for (const read of readers) expect(read()).toBe(first);
    expect(controls()).toBe(source.getSnapshot());
    publish("b", data);
    for (const read of [controls, ...readers])
      expect(read()).toBe(source.getSnapshot());
    const next = groups();
    const completed = { ...turn, status: "completed" };
    for (const value of [completed, { ...completed, model: "another" }]) {
      publish("b", value);
      expect(tasks()).toBe(source.getSnapshot());
      expect(settings()).toBe(source.getSnapshot());
      expect(widget()).toBe(next);
      expect(groups()).toBe(next);
    }
    publish("b", { ...completed, model: "another" }, 2);
    expect(tasks()).toBe(source.getSnapshot());
    expect(groups()).toBe(next);
  }
});

test("the Computer Use card observes its own session while settings observe every computer", () => {
  const source = createStateSource();
  const widget = accessSnapshot(source, "mac");
  const settings = accessSettingsSnapshot(source);
  const machine = (id: string, ticket: string, name = "Model") => ({
    online: true,
    snapshot: {
      revision: 1,
      plugins: {
        "computer-use": { owner: id, session: { ticket } },
        providers: { items: [{ id: "codex", name }] },
      },
    },
  });
  const publish = (ticket: string, other: string, name?: string) =>
    source.publish({
      local: null,
      nodes: { mac: machine("mac", ticket, name), lab: machine("lab", other) },
    });
  publish("one", "one");
  const initial = widget();
  expect(settings()).toBe(initial);
  publish("one", "two");
  expect(settings()).toBe(source.getSnapshot());
  expect(widget()).toBe(initial);
  publish("two", "two");
  expect(widget()).toBe(source.getSnapshot());
  expect(settings()).toBe(source.getSnapshot());
  publish("two", "two", "Renamed");
  expect(widget()).toBe(source.getSnapshot());
  expect(settings()).toBe(source.getSnapshot());
});

test("background usage and command output do not rebind the active composer", () => {
  const source = createStateSource();
  const publish = (mac: Json, server: Json = turn) =>
    source.publish({
      local: "mac",
      nodes: { mac: host(local, mac), server: host(remote, server) },
    });
  const active = activeSnapshot(source, "mac", "42");
  const delivery = activeSnapshot(source, "mac", "42", true);
  const summary = summarySnapshot(source);
  const reply = replySnapshot(source, "mac", "42");
  publish(turn);
  const first = source.getSnapshot();
  for (const read of [active, delivery, summary, reply])
    expect(read()).toBe(first);
  const meters = { ...turn, usage: { input: 55, output: 22 } };
  publish(turn, meters);
  const next = source.getSnapshot();
  for (const read of [active, delivery, summary, reply])
    expect(read()).toBe(first);
  expect(readProviders(next, "mac")).toBe(readProviders(first, "mac"));
  expect(readTurn(next, "mac", "42")).toBe(readTurn(first, "mac", "42"));
  expect(readTurn(next, "server", "42")).not.toBe(
    readTurn(first, "server", "42"),
  );
  publish(meters, meters);
  for (const read of [active, delivery, summary]) expect(read()).toBe(first);
  expect(readTurn(reply(), "mac", "42")?.usage).toEqual(meters.usage);

  const changed = { ...meters, runningCommands: [{ id: "c", output: "next" }] };
  publish(changed, meters);
  expect(active()).toBe(source.getSnapshot());
  expect(delivery()).toBe(first);
  expect(summary()).toBe(first);
  publish(changed, { ...meters, question: { id: "q" } });
  expect(summary()).toBe(source.getSnapshot());
  expect(delivery()).toBe(first);

  const deliveryChanges: Record<string, Json>[] = [
    { permissionMode: "full" },
    { status: "running" },
    { provider: "new" },
    { model: "next" },
    { sessionOptions: { thinking: true } },
    { id: "different" },
  ];
  for (const field of deliveryChanges) {
    publish({ ...turn, ...field });
    expect(delivery()).toBe(source.getSnapshot());
  }

  const legacy = { ...turn, status: "failed" };
  const { usage: _, ...unstarted } = legacy;
  publish(unstarted);
  expect(readTurn(summary(), "mac", "42")?.lastRunProvider).toBeUndefined();
  publish(legacy);
  expect(readTurn(summary(), "mac", "42")?.lastRunProvider).toBe(
    choice.provider,
  );
});

test("device subscriptions follow phone identities and pairing availability without a node revision", () => {
  const source = createStateSource();
  const devices = deviceSnapshot(source);
  const view = { local: "mac", nodes: { mac: host(local, turn) } };
  source.publish(view);
  expect(devices().devices).toBeUndefined();
  source.publish({
    ...view,
    devices: { p: { kind: "phone", connectedAt: 123 } },
  });
  expect(devices().devices?.p.connectedAt).toBe(123);
  source.publish({ ...view, canPairPhone: true });
  expect(devices().canPairPhone).toBe(true);
  source.publish({ ...view, phoneId: "self" });
  expect(devices().phoneId).toBe("self");
});

test("the last launch is independent of queued choices and tolerates legacy snapshots", () => {
  const last = (fields: Record<string, Json>) =>
    readTurn(
      fixture({ id: "turn", ...choice, status: "running", ...fields }, false),
      "mac",
      "42",
    )?.lastRunProvider;
  for (const status of ["running", "waiting", "cancelling", "completed"]) {
    expect(last({ status })).toBe("codex");
  }
  for (const status of ["queued", "cancelled", "interrupted", "failed"]) {
    expect(last({ status })).toBeUndefined();
    expect(last({ status, lastRunProvider: "claude" })).toBe("claude");
  }
  for (const status of ["cancelled", "interrupted", "failed"]) {
    expect(last({ status, usage: turn.usage })).toBe("codex");
    expect(last({ status, activityRevision: 1 })).toBe("codex");
  }
  expect(last({ status: "queued", usage: turn.usage })).toBeUndefined();
  expect(last({ status: "running", lastRunProvider: null })).toBeUndefined();
  for (const lastRunProvider of [null, 1, "", "bad value", "x".repeat(65)]) {
    expect(last({ lastRunProvider })).toBeUndefined();
  }
});

test("each picker sees only the target host's providers and chat, even for equal IDs", () => {
  const state = fixture();
  expect(readProviders(state, "mac")).toEqual([local]);
  expect(readProviders(state, "server")).toEqual([remote]);
  expect(readProviders(state, "missing")).toEqual([]);
  expect(readTurn(state, "server", "42")?.id).toBe("remote");
  expect(readTurn(state, "mac", "42")?.choice).toEqual(choice);
  expect(readTurn(state, "mac", "other")).toBeUndefined();
  expect(
    readTurn(fixture({ id: "short", status: "invalid" }), "mac", "42"),
  ).toBeUndefined();
  expect(readChoice({ provider: "-arg" })).toBeNull();
  expect(
    readChoice({
      provider: "codex",
      model: "-x",
      effort: "a\n",
      serviceTier: "unknown",
    }),
  ).toEqual({ provider: "codex" });
});

test("display names and stored preferences never grant permissions on the wire", () => {
  const saved = { ...choice, modelName: "Local name", permissionMode: "full" };
  expect(readChoice(saved)).toEqual({ ...choice, modelName: "Local name" });
  expect(
    readChoice({
      provider: "codex",
      modelName: "Detached name",
      permissionMode: "auto",
    }),
  ).toEqual({ provider: "codex" });
  const payload = sendAction(saved, "chat", "ask").payload;
  expect(payload).toMatchObject(choice);
  expect(payload).not.toHaveProperty("modelName");
  expect(payload).not.toHaveProperty("permissionMode");
  expect(sendAction(saved, "chat", "ask", "auto").payload).toMatchObject({
    permissionMode: "auto",
  });
  const state = mergeState({
    local: "mac",
    nodes: {
      mac: host(
        {
          ...local,
          ...{
            permissionModes: ["full", "unsupported", "accept-edits", "full"],
          },
        },
        turn,
      ),
    },
  });
  expect(readProviders(state, "mac")[0]?.permissionModes).toEqual([
    "accept-edits",
    "full",
  ]);
  expect(
    readTurn(fixture({ ...turn, permissionMode: "invalid" }), "mac", "42")
      ?.permissionMode,
  ).toBeUndefined();
  expect(
    readTurn(fixture({ ...turn, permissionMode: "auto" }), "mac", "42")
      ?.permissionMode,
  ).toBe("auto");
});

test("model search matches display name and ID, filters flags and unsupported choices", () => {
  const list = readModels([
    { id: "a", name: "Other" },
    {
      id: "x/2",
      name: "Example",
      default: true,
      efforts: ["low", "low", "--flag", "ю".repeat(33)],
      serviceTiers: ["fast", "fast", "unknown"],
    },
    { id: "a", name: "Duplicate" },
    { id: "--flag" },
    { id: "ю".repeat(130) },
    null,
  ]);
  expect(list.map((model) => model.id)).toEqual(["x/2", "a"]);
  expect(list[0].efforts).toEqual(["low"]);
  expect(list[0].serviceTiers).toEqual(["fast"]);
  expect(searchModels(list, "  2 example  ")).toEqual([list[0]]);
  const provider = plugin.chat.agents(fixture(), "mac")[0];
  expect(searchModels(list, "   ")).toBe(list);
  expect(searchModels(list, provider.name.toUpperCase(), provider)).toBe(list);
  expect(searchModels(list, `${provider.id} example 2`, provider)).toEqual([
    list[0],
  ]);
  expect(searchModels(list, "nope")).toEqual([]);
  expect(() => readModels({})).toThrow();
});

test("new chat defaults never leak into an existing chat or shadow a newer remote turn", () => {
  const current = { id: "turn-1", choice };
  const preferred = { provider: "local" };
  const manual = { turnId: current.id, choice: null };
  expect(selection(undefined, undefined, undefined, preferred)).toBe(preferred);
  expect(selection("42", undefined, undefined, preferred)).toBeNull();
  expect(selection("42", undefined, undefined, preferred, choice)).toBe(choice);
  expect(
    selection("42", undefined, { choice: null }, preferred, choice),
  ).toBeNull();
  expect(selection("42", current, undefined, null, preferred)).toBe(choice);
  expect(selection("42", current, manual, preferred)).toBeNull();
  expect(
    selection("42", { ...current, id: "turn-2" }, manual, preferred),
  ).toEqual(choice);
  const provider = readProviders(fixture(), "mac")[0];
  expect(mode(null, undefined)).toBe("send");
  expect(mode(choice, provider)).toBe("send");
  expect(mode(choice, undefined)).toBe("blocked");
  expect(mode(choice, { ...provider, available: false })).toBe("blocked");
  expect(mode(choice, { ...provider, enabled: false })).toBe("blocked");
  for (const status of ["running", "waiting", "cancelling"]) {
    expect(
      mode(
        choice,
        provider,
        readTurn(fixture({ ...turn, status }), "mac", "42"),
      ),
    ).toBe("busy");
  }
});

test("one provider prompt creates the chat once and never sends an extra note", async () => {
  const draft = { ...blankDraft, text: "  exact prompt\n" };
  const dispatch = mock(
    async (_node: string, action: Action): Promise<Json> =>
      action.action === "create"
        ? { id: "42" }
        : { id: 1, text: draft.text, role: "user", turnId: turn.id },
  );
  const created = mock((_id: string) => {});
  const action = (id: string, text: string) => sendAction(choice, id, text);
  const result = await submitDraft(dispatch, "mac", null, draft, () => {}, {
    mode: "send",
    action,
    created,
  });
  expect(result).toBe(blankDraft);
  expect(created).toHaveBeenCalledWith("42");
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls[1]).toEqual([
    "mac",
    {
      plugin: "providers",
      action: "send",
      payload: {
        id: "42",
        text: draft.text,
        ...choice,
        requestId: expect.any(String),
      },
    },
  ]);
  expect(action("42", draft.text)).not.toEqual(dispatch.mock.calls[1][1]);
  for (const mode of ["busy", "blocked"] as const) {
    expect(
      await submitDraft(dispatch, "mac", null, draft, () => {}, {
        mode,
        action,
      }),
    ).toBe(draft);
  }
  expect(dispatch).toHaveBeenCalledTimes(2);
});

test("a missing provider receipt preserves text and blocks automatic replay", async () => {
  const dispatch = mock(async () => {
    throw "outcome_unknown";
  });
  const draft = { ...blankDraft, text: "hello" };
  const agent = {
    mode: "send" as const,
    action: (id: string, text: string) => sendAction(choice, id, text),
  };
  const chat = { nodeId: "mac", id: "42" };
  const result = await submitDraft(
    dispatch,
    "mac",
    chat,
    draft,
    () => {},
    agent,
  );
  expect(result).toEqual({ text: draft.text, status: "unknownSend" });
  await submitDraft(dispatch, "mac", chat, result, () => {}, agent);
  expect(dispatch).toHaveBeenCalledTimes(1);
});

test("cancellation and each permission response are bound to a concrete turn", () => {
  expect(turnAction("42", "turn-1")).toEqual({
    plugin: "providers",
    action: "cancel",
    payload: { id: "42", turnId: "turn-1" },
  });
  for (const allow of [false, true])
    expect(turnAction("42", "turn-1", { allow, permissionId: "p1" })).toEqual({
      plugin: "providers",
      action: "respond",
      payload: { id: "42", turnId: "turn-1", permissionId: "p1", allow },
    });
});

test("rendering settings, the composer and approvals does not dispatch actions", () => {
  const dispatch = mock(async () => null);
  const state = fixture({ ...turn, modelName: "Test model" });
  const host = {
    id: "chats",
    Component: () => (
      <>
        <Slot name="chats.runtime" />
        <Timeline state={state} dispatch={dispatch} />
        <Submit state={state} dispatch={dispatch} />
      </>
    ),
  };
  const content = renderToStaticMarkup(
    <ComposerContext
      value={{
        nodeId: "mac",
        id: "42",
        online: true,
        locked: false,
        bind: () => () => {},
        insert: () => {},
        voiceBusy: () => {},
      }}
    >
      <ProviderSettings state={state} dispatch={dispatch} />
      <PluginHost plugins={[host, plugin]} state={state} dispatch={dispatch} />
    </ComposerContext>,
  );
  expect(content).toContain("Test model");
  expect(content).not.toContain("gpt-test");
  expect(content).toContain("Edit &lt;draft&gt;?");
  expect(content).toContain("Streaming &lt;data&gt;");
  expect(content).toContain(i18n.t("allow", { ns: "chat-renderer" }));
  expect(content).toContain(i18n.t("deny", { ns: "chat-renderer" }));
  expect(content).toContain(i18n.t("stop", { ns: "chat-composer" }));
  expect(content).not.toContain("Remote ACP");
  expect(settingsPages([plugin])[0].key).toBe("providers/models");
  expect(dispatch).not.toHaveBeenCalled();
});

test("persisted replies replace streaming content and stale approvals cannot be acted on", () => {
  const state = fixture({ ...turn, status: "completed" });
  const dispatch = mock(async () => null);
  const content = renderToStaticMarkup(
    <ComposerContext
      value={{
        nodeId: "mac",
        id: "42",
        online: true,
        locked: false,
        bind: () => () => {},
        insert: () => {},
        voiceBusy: () => {},
      }}
    >
      <PluginHost
        plugins={[
          {
            id: "host",
            Component: () => (
              <>
                <LastReply value="turn-1">
                  <Timeline state={state} dispatch={dispatch} />
                </LastReply>
                <Submit state={state} dispatch={dispatch} />
              </>
            ),
          },
          plugin,
        ]}
        state={state}
        dispatch={dispatch}
      />
    </ComposerContext>,
  );
  expect(content).not.toContain("Streaming");
  expect(content).not.toContain("<button");
  const messages = readPage({
    hasMore: false,
    messages: [
      { id: 1, text: "Question", createdAt: 1 },
      {
        id: 2,
        text: "Answer",
        role: "assistant",
        turnId: "turn-1",
        createdAt: 2,
      },
    ],
  }).messages;
  expect(messages.map((item) => item.role)).toEqual(["user", "assistant"]);
  expect(messages[1].turnId).toBe("turn-1");
  expect(() =>
    readPage({
      hasMore: false,
      messages: [{ id: 1, text: "?", role: "admin", createdAt: 0 }],
    }),
  ).toThrow();
});

test("provider dictionaries match down to interpolation variables", () => {
  function template(value: Json): unknown {
    if (typeof value === "string") return value.match(/{{\w+}}/g)?.sort() ?? [];
    if (!value || typeof value !== "object") throw Error("Invalid translation");
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, template(child)]),
    );
  }
  expect(template(en)).toEqual(template(ru));
});
