import type {
  AgentInfo,
  Choice,
  Model,
  SessionOption,
  SessionOptions,
} from "@inf.codes/plugin-sdk/chat";

export function ready(agent?: AgentInfo) {
  return !!agent?.available && agent.enabled;
}

export function searchModels(
  models: Model[],
  query: string,
  agent?: AgentInfo,
) {
  const search = query.trim().toLowerCase();
  if (!search) return models;
  const provider = agent ? `${agent.name} ${agent.id}`.toLowerCase() : "";
  const parts = search.split(/\s+/).filter((part) => !provider.includes(part));
  if (!parts.length) return models;
  return models.filter(({ id, name }) => {
    const text = `${id} ${name}`.toLowerCase();
    return parts.every((part) => text.includes(part));
  });
}

export function reasoningName(level: string) {
  if (level.toLowerCase() === "xhigh") return "XHigh";
  return level.charAt(0).toUpperCase() + level.slice(1);
}

export function modelLabel(choice: Choice | null, agent?: AgentInfo) {
  return choice?.modelName?.trim() || agent?.name;
}

// Keep only settings supported by this exact agent and model. The display
// name belongs to the local choice and never replaces the wire identifier.
export function modelChoice(
  agent: AgentInfo,
  model: Model | undefined,
  previous: Choice | null,
  fallback?: Model,
): Choice {
  const active = model ?? fallback;
  const saved = previous?.provider === agent.id ? previous : null;
  const effort = saved?.effort;
  const tier = saved?.serviceTier;
  const fields = agent.sessionOptions ? (active?.sessionOptions ?? []) : [];
  const sessionOptions = selectedOptions(fields, saved?.sessionOptions ?? {});
  return {
    provider: agent.id,
    ...(model && { model: model.id, modelName: model.name }),
    ...(effort && active?.efforts.includes(effort) && { effort }),
    ...(tier && active?.serviceTiers.includes(tier) && { serviceTier: tier }),
    ...(agent.plan && saved?.promptMode && { promptMode: saved.promptMode }),
    ...(Object.keys(sessionOptions).length > 0 && { sessionOptions }),
  };
}

// Do not carry overrides across providers or a refresh that removed a choice.
export function selectedOptions(
  fields: SessionOption[],
  saved: SessionOptions,
) {
  const result: SessionOptions = {};
  for (const field of fields) {
    const value = saved[field.id];
    if (
      typeof field.currentValue === "boolean"
        ? typeof value === "boolean"
        : field.options?.some((choice) => choice.value === value)
    )
      result[field.id] = value;
  }
  return result;
}

export function reasoningBars(level: string) {
  switch (level.toLowerCase()) {
    case "none":
    case "off":
      return 0;
    case "minimal":
    case "low":
      return 1;
    case "medium":
      return 2;
    case "high":
      return 3;
    case "xhigh":
      return 4;
    case "max":
      return 5;
    case "ultra":
      return 6;
  }
}
