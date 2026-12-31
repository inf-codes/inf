import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import labels from "./locales/models.en.json";
import { ModelIndicators } from "./model-button";
import { ModelControls } from "./model-options";
import type { AgentInfo, Choice, Model } from "./models";
import { modelChoice, modelLabel, reasoningBars, searchModels } from "./models";
import { Picker } from "./picker";

const agent: AgentInfo = {
  id: "agent-a",
  name: "Local agent",
  enabled: true,
  available: true,
  plan: true,
  sessionOptions: true,
};
const model: Model = {
  id: "private-wire-id",
  name: "Small model",
  default: true,
  efforts: ["low", "medium", "high", "xhigh"],
  serviceTiers: ["default", "fast", "ultrafast"],
  sessionOptions: [{ id: "thinking", name: "Thinking", currentValue: false }],
};
const choice: Choice = {
  provider: agent.id,
  model: model.id,
  modelName: model.name,
  effort: "xhigh",
  serviceTier: "ultrafast",
  promptMode: "plan",
  sessionOptions: { thinking: true },
};

test("a choice has a local display name and searching can mix model and agent terms", () => {
  expect(modelLabel(choice, agent)).toBe("Small model");
  expect(modelLabel({ ...choice, modelName: undefined }, agent)).toBe(
    agent.name,
  );
  expect(modelLabel({ ...choice, modelName: undefined })).toBeUndefined();
  expect(searchModels([model], "Small LOCAL", agent)).toEqual([model]);
  expect(searchModels([model], "local private-wire", agent)).toEqual([model]);
  expect(searchModels([model], "local absent", agent)).toEqual([]);
});

test("changing agents and capabilities drops incompatible options and retains supported ones only", () => {
  expect(modelChoice(agent, model, choice)).toEqual(choice);
  expect(modelChoice({ ...agent, id: "other" }, model, choice)).toEqual({
    provider: "other",
    model: model.id,
    modelName: model.name,
  });
  expect(
    modelChoice(
      { ...agent, plan: false, sessionOptions: false },
      { ...model, efforts: ["low"], serviceTiers: [] },
      choice,
    ),
  ).toEqual({ provider: agent.id, model: model.id, modelName: model.name });
  const automatic = modelChoice(agent, undefined, choice, model);
  expect(automatic).not.toHaveProperty("model");
  expect(automatic).not.toHaveProperty("modelName");
  expect(automatic.effort).toBe("xhigh");
});

test("the quick picker contains no secondary settings page and does not request catalogs before mount", () => {
  const load = mock(async () => [model]);
  const choose = mock(() => {});
  const view = renderToStaticMarkup(
    <Picker
      nodeId="mac"
      providers={[
        agent,
        { ...agent, id: "other", name: "Disabled agent", enabled: false },
      ]}
      load={load}
      choose={choose}
      choice={choice}
    />,
  );
  expect(view).toContain(agent.name);
  expect(view).toContain(labels.search);
  expect(view).toContain(labels.more);
  for (const label of [
    labels.access,
    labels.accessTitle,
    labels.premium,
    labels.promptMode,
    model.id,
    "Disabled agent",
  ])
    expect(view).not.toContain(label);
  expect(load).not.toHaveBeenCalled();
  expect(choose).not.toHaveBeenCalled();
});

test("the footer is driven by actual capabilities and exposes slider steps to keyboard users", () => {
  const change = mock(() => {});
  const view = renderToStaticMarkup(
    <ModelControls choice={choice} model={model} onChange={change} />,
  );
  expect(view).toContain('type="range"');
  expect(view).toContain('aria-valuetext="XHigh"');
  expect(view).toContain('aria-valuenow="4"');
  expect(view).toContain('step="1"');
  expect(view).toContain('role="combobox"');
  expect(view).toContain("Ultrafast");
  expect(view).not.toContain(labels.premium);
  const extended = {
    ...model,
    efforts: [...model.efforts, "max", "ultra", "persistent"],
    serviceTiers: ["default", "fast"],
  };
  const codex = { ...agent, id: "inf.provider-codex" };
  const previous = {
    ...choice,
    provider: codex.id,
    effort: "persistent",
    serviceTier: "priority",
  };
  const selected = modelChoice(codex, extended, previous);
  expect(selected.serviceTier).toBe("fast");
  const extendedView = renderToStaticMarkup(
    <ModelControls choice={selected} model={extended} onChange={change} />,
  );
  expect(extendedView).toContain('aria-valuetext="Persistent"');
  expect(extendedView).toContain('aria-valuenow="7"');
  expect(extendedView).toContain("Fast");
  expect(extendedView).not.toContain("Priority");
  expect(modelChoice(codex, model, selected).effort).toBeUndefined();
  const none = renderToStaticMarkup(
    <ModelControls
      choice={choice}
      model={{ ...model, efforts: [], serviceTiers: ["default"] }}
      onChange={change}
    />,
  );
  expect(none).toBe("");
  expect(change).not.toHaveBeenCalled();
});

test("compact model indicators reflect supported effort and speed without pretending to know custom levels", () => {
  expect(
    [
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
      "persistent",
      "custom",
    ].map(reasoningBars),
  ).toEqual([0, 1, 2, 3, 4, 5, 6, 7, undefined]);
  const view = (tier: string, effort: string) =>
    renderToStaticMarkup(<ModelIndicators effort={effort} tier={tier} />);
  expect(view("fast", "medium").match(/data-icon="lightning"/g)).toHaveLength(
    1,
  );
  expect(
    view("ultrafast", "xhigh").match(/data-icon="lightning"/g),
  ).toHaveLength(1);
  expect(view("ultrafast", "ultra")).toContain('data-effort-bars="6"');
  expect(view("fast", "")).toContain('data-effort-bars="auto"');
  expect(view("ultrafast", "ultra")).not.toContain('data-icon="brain"');
  expect(view("ultrafast", "xhigh")).toContain('data-effort-bars="4"');
  expect(view("default", "other")).not.toContain("data-effort-bars");
  expect(view("default", "high")).not.toContain('data-icon="lightning"');
});

test("the first render of a warmed picker already contains model names and controls without dispatch", () => {
  const load = Object.assign(
    mock(async () => [model]),
    {
      peek: (node: string, id: string) =>
        node === "mac" && id === agent.id ? [model] : undefined,
    },
  );
  const view = (nodeId: string) =>
    renderToStaticMarkup(
      <Picker
        nodeId={nodeId}
        providers={[agent]}
        load={load}
        choose={() => {}}
        choice={choice}
      />,
    );
  expect(view("mac")).toContain(model.name);
  expect(view("mac")).toContain('aria-valuetext="XHigh"');
  expect(view("mac")).not.toContain(labels.loadingModels);
  expect(view("server")).not.toContain(model.name);
  expect(view("server")).toContain(labels.loadingModels);
  expect(load).not.toHaveBeenCalled();
});
