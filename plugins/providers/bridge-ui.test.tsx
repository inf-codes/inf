import { expect, mock, test } from "bun:test";
import { registerTranslations } from "@inf.codes/i18n";
import { mergeState } from "@inf.codes/plugin-sdk";
import { renderToStaticMarkup } from "react-dom/server";
import modelEnglish from "../chat-composer/locales/models.en.json";
import modelRussian from "../chat-composer/locales/models.ru.json";
import { selectedOptions } from "../chat-composer/models";
import { AccessNotice, Picker } from "../chat-composer/picker";
import { Limits } from "../provider-limits/usage";
import { readReport } from "./diagnostics";
import { Environment } from "./environment";
import { ProviderIcon } from "./icons";
import en from "./locales/en.json";
import ru from "./locales/ru.json";
import {
  mode,
  readChoice,
  readModels,
  readProviders,
  readQuestion,
  readTurn,
  sendAction,
} from "./model";
import { agentInfo } from "./presentation";

registerTranslations("providers", { en, ru });

const pi = {
  id: "pi",
  kind: "pi" as const,
  available: true,
  enabled: true,
  name: "Pi",
  bridge: true,
};
const choice = {
  provider: "codex",
  promptMode: "plan" as const,
  sessionOptions: { thinking: false, verbosity: "short" },
};
const question = {
  id: "form",
  questions: [
    {
      id: "where",
      prompt: "Which folder?",
      shortLabel: "Folder",
      multiSelect: false,
      allowFreeText: true,
      required: true,
      options: [],
    },
    {
      id: "what",
      prompt: "Which files?",
      shortLabel: "Files",
      multiSelect: true,
      allowFreeText: false,
      required: false,
      options: [{ label: "Tests", value: "test", description: "Only tests" }],
    },
  ],
};

test("Pi, pending inputs, retries, forks and activity metadata survive a snapshot", () => {
  const value = {
    id: "turn",
    status: "waiting",
    ...choice,
    question,
    retryOf: "prior",
    forkOf: "parent",
    activityRevision: 7,
    activities: [{ type: "text", text: "draft" }],
  };
  const state = mergeState({
    local: "mac",
    nodes: {
      mac: {
        online: true,
        snapshot: {
          revision: 1,
          plugins: { providers: { items: [pi], turns: { chat: value } } },
        },
      },
    },
  });
  expect(readProviders(state, "mac")).toEqual([pi]);
  const turn = readTurn(state, "mac", "chat");
  expect(turn?.question).toEqual(question);
  expect(turn?.retryOf).toBe("prior");
  expect(turn?.forkOf).toBe("parent");
  expect(turn?.activityRevision).toBe(7);
  expect(turn?.activities).toEqual(value.activities);
  expect(turn?.choice).toEqual(choice);
  expect(readQuestion({ ...question, questions: [] })).toBeUndefined();
  expect(
    readQuestion({
      ...question,
      questions: [...question.questions, ...question.questions],
    }),
  ).toBeUndefined();
  expect(
    readQuestion({
      ...question,
      questions: [{ id: "field", prompt: "?", options: [] }],
    }),
  ).toBeUndefined();
});

test("plan mode and typed options only apply to compatible providers and the current model", () => {
  const codex = { ...pi, id: "codex", kind: "codex" as const };
  expect(mode(choice, codex)).toBe("send");
  expect(mode(choice, { ...codex, bridge: false })).toBe("blocked");
  expect(mode({ ...choice, provider: "pi" }, pi)).toBe("blocked");
  expect(
    mode({ provider: "pi", sessionOptions: { thinking: false } }, pi),
  ).toBe("send");
  const parsed = readChoice({
    ...choice,
    sessionOptions: {
      ...choice.sessionOptions,
      permissionMode: "full",
      unknown: true,
      effort: "--flag",
    },
  });
  expect(parsed).toEqual(choice);
  const fields = readModels([
    {
      id: "v1",
      sessionOptions: [
        { id: "thinking", name: "Think", currentValue: true },
        {
          id: "verbosity",
          name: "Verbosity",
          currentValue: "short",
          options: [
            { value: "short", name: "Short" },
            { value: "-flag", name: "Unsafe" },
          ],
        },
        { id: "verbosity", currentValue: false },
        { id: "permissionMode", currentValue: false },
      ],
    },
  ])[0].sessionOptions;
  expect(fields.map((item) => item.id)).toEqual(["thinking", "verbosity"]);
  expect(fields[1].options).toEqual([{ value: "short", name: "Short" }]);
  expect(
    selectedOptions(fields, { ...choice.sessionOptions, fast: true }),
  ).toEqual(choice.sessionOptions);
  expect(
    selectedOptions(fields, { thinking: "false", verbosity: "removed" }),
  ).toEqual({});
  expect(selectedOptions([], choice.sessionOptions)).toEqual({});
  expect(sendAction(choice, "chat", "ask").payload).toMatchObject(choice);
});

test("provider details and access notice are read-only and use local monochrome marks", () => {
  const dispatch = mock(async () => null);
  const html = renderToStaticMarkup(
    <>
      <AccessNotice />
      <Environment dispatch={dispatch} id="pi" nodeId="mac" />
      <ProviderIcon provider={pi} />
    </>,
  );
  expect(dispatch).not.toHaveBeenCalled();
  expect(html).toContain(modelEnglish.accessTitle);
  expect(html).not.toMatch(/\bbb\b/i);
  expect(html).toContain(modelEnglish.access);
  expect(html).toContain('viewBox="100 100 600 600"');
  expect(html).toContain('fill="currentColor"');
});

test("the adapter advertises supported actions without exposing wire-specific fields", () => {
  const codex = { ...pi, kind: "codex" as const, id: "codex" };
  expect(agentInfo(codex)).toMatchObject({
    responseFormat: "codex",
    plan: true,
    sessionOptions: true,
    acceptEdits: true,
    fork: true,
    steer: true,
  });
  expect(agentInfo({ ...codex, bridge: false })).toMatchObject({
    responseFormat: "codex",
    plan: false,
    sessionOptions: false,
    acceptEdits: false,
    fork: false,
    steer: false,
  });
  expect(agentInfo(pi)).toMatchObject({ plan: false, fork: true, steer: true });
  expect(agentInfo(pi)).not.toHaveProperty("kind");
  expect(agentInfo(pi)).not.toHaveProperty("bridge");
  const acp = { ...pi, kind: "acp" as const, id: "acp-custom" };
  expect(agentInfo(acp)).toMatchObject({
    responseFormat: "standard",
    plan: false,
    fork: false,
    steer: false,
  });
  for (const id of [
    "acp-opencode",
    "acp-omp",
    "acp-hermes-agent",
    "acp-antigravity",
  ]) {
    expect(agentInfo({ ...acp, id })).toMatchObject({
      fork: true,
      steer: false,
    });
    expect(agentInfo({ ...acp, id, bridge: false }).fork).toBe(false);
  }
});

test("the composer accepts a third-party selector and leaves model loading to the client", () => {
  const agent = {
    id: "custom-agent",
    name: "Custom agent",
    enabled: true,
    available: true,
    icon: <span>Custom icon</span>,
    plan: true,
    acceptEdits: true,
  };
  const selector = {
    nodeId: "desktop",
    providers: [agent],
    choice: { provider: agent.id },
    load: mock(async () => []),
    choose: mock(() => {}),
  };
  const html = renderToStaticMarkup(<Picker {...selector} />);
  expect(html).toContain(agent.name);
  expect(html).toContain("Custom icon");
  expect(html).not.toContain(modelEnglish.promptMode);
  expect(html).not.toContain(modelEnglish.standard);
  expect(html).not.toContain("<select");
  const plan = renderToStaticMarkup(
    <Picker
      {...selector}
      choice={{ ...selector.choice, promptMode: "plan" }}
    />,
  );
  expect(plan).not.toContain(modelEnglish.plan);
  expect(html).not.toContain(modelEnglish.accessTitle);
  expect(html).not.toContain(modelEnglish.manage);
  const manual = renderToStaticMarkup(<Picker {...selector} choice={null} />);
  expect(manual).not.toContain(modelEnglish.manualHint);
  expect(manual).not.toContain(modelEnglish.accessTitle);
  const limited = renderToStaticMarkup(
    <Picker
      {...selector}
      providers={[{ ...agent, plan: false, acceptEdits: false }]}
    />,
  );
  expect(limited).not.toContain(modelEnglish.plan);
  expect(limited).not.toContain(modelEnglish.promptMode);
  expect(limited).not.toContain(modelEnglish.accessTitle);
  expect(selector.choose).not.toHaveBeenCalled();
  expect(selector.load).not.toHaveBeenCalled();
  expect(Object.keys(modelEnglish).sort()).toEqual(
    Object.keys(modelRussian).sort(),
  );
});

test("diagnostics show safe metadata, handle unavailable reports and discard private values", () => {
  const health = readReport("health", {
    supported: true,
    health: {
      status: "ready",
      installedVersion: "1.2",
      minimumSupportedVersion: "1.0",
      planLabel: "Test",
      canInstall: false,
      canUpdate: true,
      accountEmail: "hidden",
      loginCommand: "never render",
      statusMessage: "internal",
    },
  });
  expect(health).toEqual({
    kind: "health",
    status: "ready",
    installed: "1.2",
    minimum: "1.0",
    plan: "Test",
    canInstall: false,
    canUpdate: true,
  });
  const usage = readReport("usage", {
    supported: true,
    usage: {
      status: "ok",
      planLabel: "Test",
      windows: [
        null,
        {
          label: "Monthly",
          usedPercent: 54.2,
          resetsAt: "invalid",
          cost: { usedUsdCents: 125, limitUsdCents: 500 },
        },
      ],
    },
  });
  expect(usage).toEqual({
    kind: "usage",
    status: "ok",
    plan: "Test",
    windows: [
      { label: "Monthly", usedPercent: 54.2, cost: { used: 1.25, limit: 5 } },
    ],
  });
  expect(
    renderToStaticMarkup(
      <Limits windows={usage.kind === "usage" ? (usage.windows ?? []) : []} />,
    ),
  ).toContain('value="54.2"');
  const commands = readReport("commands", [
    { name: "list", description: "List items", inputHint: "<path>" },
    { name: "/list", description: "List items", inputHint: "<path>" },
    null,
  ]);
  expect(commands).toEqual({
    kind: "commands",
    commands: [
      { name: "/list", description: "List items", inputHint: "<path>" },
    ],
  });
  expect(
    renderToStaticMarkup(
      <Limits windows={[{ label: "<period>", usedPercent: 1 }]} />,
    ),
  ).toContain("&lt;period&gt;");
  expect(readReport("health", { supported: false })).toEqual({
    kind: "unsupported",
  });
  expect(readReport("usage", { supported: true })).toEqual({ kind: "failed" });
  expect(readReport("commands", null)).toEqual({ kind: "failed" });
});
