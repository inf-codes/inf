import type {
  AgentInfo,
  Model,
  SessionOption,
  SessionOptions,
} from "@inf.codes/plugin-sdk/chat";

export function ready(agent?: AgentInfo) {
  return !!agent?.available && agent.enabled;
}

export function searchModels(models: Model[], query: string) {
  const parts = query.toLowerCase().trim().split(/\s+/);
  return models.filter(({ id, name }) => {
    const text = `${id} ${name}`.toLowerCase();
    return parts.every((part) => text.includes(part));
  });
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
