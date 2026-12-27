import {
  type Action,
  type AppState,
  isObject,
  type Json,
} from "@inf.codes/plugin-sdk";

export interface Provider {
  id: string;
  name: string;
  kind: "codex" | "claude" | "acp" | "pi";
  available: boolean;
  enabled: boolean;
  bridge: boolean;
}

export type SessionOptions = Record<string, string | boolean>;
export interface SessionOption {
  id: string;
  name: string;
  currentValue: string | boolean;
  options?: { value: string; name: string }[];
}

export type Choice = {
  provider: string;
  model?: string;
  effort?: string;
  serviceTier?: string;
  promptMode?: "plan";
  sessionOptions?: SessionOptions;
};

export interface Model {
  id: string;
  name: string;
  default: boolean;
  efforts: string[];
  serviceTiers: string[];
  sessionOptions: SessionOption[];
}

const statuses = [
  "running",
  "waiting",
  "cancelling",
  "cancelled",
  "completed",
  "failed",
  "interrupted",
] as const;

export interface Question {
  id: string;
  questions: {
    id: string;
    prompt: string;
    shortLabel?: string;
    allowFreeText: boolean;
    multiSelect: boolean;
    required: boolean;
    options: { label: string; value: string; description?: string }[];
  }[];
}

export interface Turn {
  id: string;
  choice: Choice;
  status: (typeof statuses)[number];
  text: string;
  thinking: string;
  tools: { id: string; name: string; status: string }[];
  permissions: { id: string; tool: string; description: string }[];
  question?: Question;
  activityRevision?: number;
  activities?: Json[];
  retryOf?: string;
  forkOf?: string;
  usage?: { input: number; output: number };
  error?: string;
}

export function readQuestion(raw: Json | undefined): Question | undefined {
  if (
    !isObject(raw) ||
    typeof raw.id !== "string" ||
    !raw.id ||
    !Array.isArray(raw.questions) ||
    !raw.questions.length ||
    raw.questions.length > 10
  )
    return;
  const questions: Question["questions"] = [];
  for (const field of raw.questions) {
    if (
      !isObject(field) ||
      typeof field.id !== "string" ||
      !field.id ||
      typeof field.prompt !== "string" ||
      !field.prompt.trim() ||
      questions.some((item) => item.id === field.id)
    )
      return;
    const options: Question["questions"][number]["options"] = [];
    if (field.options !== undefined) {
      if (!Array.isArray(field.options) || field.options.length > 4) return;
      for (const item of field.options) {
        if (
          !isObject(item) ||
          typeof item.label !== "string" ||
          !item.label.trim() ||
          typeof item.value !== "string" ||
          !item.value ||
          options.some((option) => option.value === item.value)
        )
          return;
        options.push({
          label: item.label,
          value: item.value,
          ...(typeof item.description === "string" && {
            description: item.description,
          }),
        });
      }
    }
    if (!options.length && field.allowFreeText !== true) return;
    questions.push({
      id: field.id,
      prompt: field.prompt,
      ...(typeof field.shortLabel === "string" && {
        shortLabel: field.shortLabel,
      }),
      allowFreeText: field.allowFreeText === true,
      multiSelect: field.multiSelect === true,
      required: field.required !== false,
      options,
    });
  }
  return { id: raw.id, questions };
}

function providerId(value: Json | undefined): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(value);
}

function option(value: Json | undefined, max = 256): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.trim() === value &&
    !value.startsWith("-") &&
    !/\p{Cc}/u.test(value) &&
    new TextEncoder().encode(value).length <= max
  );
}

const allowedOptions = new Set([
  "reasoning",
  "reasoning_effort",
  "thought_level",
  "effort",
  "verbosity",
  "speed",
  "service_tier",
  "fast",
  "thinking",
  "thinking_level",
  "reasoning_summary",
]);

function readOptions(raw: Json | undefined) {
  const result: SessionOptions = {};
  if (isObject(raw))
    for (const [key, value] of Object.entries(raw))
      if (
        allowedOptions.has(key) &&
        (typeof value === "boolean" || option(value, 64))
      )
        result[key] = value;
  return Object.keys(result).length ? result : undefined;
}

function readSessionOptions(raw: Json | undefined) {
  const fields: SessionOption[] = [];
  if (!Array.isArray(raw)) return fields;
  for (const field of raw) {
    if (
      !isObject(field) ||
      typeof field.id !== "string" ||
      !allowedOptions.has(field.id) ||
      fields.some((item) => item.id === field.id)
    )
      continue;
    const { id, currentValue } = field;
    const name =
      typeof field.name === "string" && field.name.trim() ? field.name : id;
    if (typeof currentValue === "boolean") {
      fields.push({ id, name, currentValue });
    } else if (option(currentValue, 64) && Array.isArray(field.options)) {
      const options: { value: string; name: string }[] = [];
      for (const item of field.options) {
        if (
          !isObject(item) ||
          !option(item.value, 64) ||
          options.some((choice) => choice.value === item.value)
        )
          continue;
        options.push({
          value: item.value,
          name:
            typeof item.name === "string" && item.name.trim()
              ? item.name
              : item.value,
        });
      }
      if (options.length) fields.push({ id, name, currentValue, options });
    }
  }
  return fields;
}

export function readChoice(value: Json | undefined): Choice | null {
  if (!isObject(value) || !providerId(value.provider)) return null;
  const { provider, model, effort, serviceTier } = value;
  const sessionOptions = readOptions(value.sessionOptions);
  return {
    provider,
    ...(option(model) && { model }),
    ...(option(effort, 64) && { effort }),
    ...(value.promptMode === "plan" && { promptMode: "plan" }),
    ...(sessionOptions && { sessionOptions }),
    ...(typeof serviceTier === "string" &&
      ["default", "fast", "ultrafast"].includes(serviceTier) && {
        serviceTier,
      }),
  };
}

export function readModels(value: Json): Model[] {
  if (!Array.isArray(value)) throw Error("Invalid model list");
  const unique = new Map<string, Model>();
  for (const model of value) {
    if (!isObject(model) || !option(model.id) || unique.has(model.id)) continue;
    const { id, name, efforts, serviceTiers } = model;
    unique.set(id, {
      id,
      name: typeof name === "string" && name.trim() ? name : id,
      default: model.default === true,
      sessionOptions: readSessionOptions(model.sessionOptions),
      efforts: Array.isArray(efforts)
        ? [
            ...new Set(
              efforts.filter((item): item is string => option(item, 64)),
            ),
          ]
        : [],
      serviceTiers: Array.isArray(serviceTiers)
        ? [
            ...new Set(
              serviceTiers.filter(
                (item): item is string =>
                  typeof item === "string" &&
                  ["default", "fast", "ultrafast"].includes(item),
              ),
            ),
          ]
        : [],
    });
  }
  return [...unique.values()].sort(
    (a, b) => Number(b.default) - Number(a.default),
  );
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

export function readProviders(state: AppState, nodeId: string) {
  const data = state.nodes[nodeId]?.snapshot?.plugins.providers;
  if (!isObject(data) || !Array.isArray(data.items)) return [];
  const providers: Provider[] = [];
  for (const item of data.items) {
    if (!isObject(item)) continue;
    const { id, name, kind, available, enabled } = item;
    if (
      providerId(id) &&
      typeof name === "string" &&
      (kind === "codex" ||
        kind === "claude" ||
        kind === "acp" ||
        kind === "pi") &&
      typeof available === "boolean" &&
      typeof enabled === "boolean"
    )
      providers.push({
        id,
        name,
        kind,
        available,
        enabled,
        bridge: item.bridge === true,
      });
  }
  return providers;
}

export function readTurn(
  state: AppState,
  nodeId: string,
  id?: string,
): Turn | undefined {
  const data = state.nodes[nodeId]?.snapshot?.plugins.providers;
  if (!id || !isObject(data) || !isObject(data.turns)) return;
  const raw = data.turns[id];
  if (!isObject(raw) || typeof raw.id !== "string" || !raw.id) return;
  const choice = readChoice(raw);
  const status = statuses.find((name) => name === raw.status);
  if (!choice || !status) return;
  const { tools, permissions, usage } = raw;
  return {
    id: raw.id,
    choice,
    status,
    text: typeof raw.text === "string" ? raw.text : "",
    thinking: typeof raw.thinking === "string" ? raw.thinking : "",
    question: readQuestion(raw.question),
    activityRevision:
      typeof raw.activityRevision === "number"
        ? raw.activityRevision
        : undefined,
    activities: Array.isArray(raw.activities) ? raw.activities : undefined,
    retryOf: typeof raw.retryOf === "string" ? raw.retryOf : undefined,
    forkOf: typeof raw.forkOf === "string" ? raw.forkOf : undefined,
    tools: Array.isArray(tools)
      ? tools.flatMap((tool) =>
          isObject(tool) &&
          typeof tool.id === "string" &&
          typeof tool.name === "string" &&
          typeof tool.status === "string"
            ? [{ id: tool.id, name: tool.name, status: tool.status }]
            : [],
        )
      : [],
    permissions: Array.isArray(permissions)
      ? permissions.flatMap((request) =>
          isObject(request) &&
          typeof request.id === "string" &&
          request.id &&
          typeof request.tool === "string" &&
          typeof request.description === "string"
            ? [
                {
                  id: request.id,
                  tool: request.tool,
                  description: request.description,
                },
              ]
            : [],
        )
      : [],
    usage:
      isObject(usage) &&
      typeof usage.input === "number" &&
      typeof usage.output === "number"
        ? { input: usage.input, output: usage.output }
        : undefined,
    error: typeof raw.error === "string" ? raw.error : undefined,
  };
}

export function active(turn?: Turn) {
  return (
    turn?.status === "running" ||
    turn?.status === "cancelling" ||
    turn?.status === "waiting"
  );
}

export function ready(provider?: Provider) {
  return !!provider?.available && provider.enabled;
}

export function mode(
  choice: Choice | null,
  provider: Provider | undefined,
  turn?: Turn,
) {
  if (active(turn)) return "busy";
  if (choice && (!ready(provider) || choice.provider !== provider?.id))
    return "blocked";
  if ((choice?.promptMode || choice?.sessionOptions) && !provider?.bridge)
    return "blocked";
  if (choice?.promptMode === "plan" && provider?.kind !== "codex")
    return "blocked";
  return "send";
}

export function sendAction(choice: Choice, id: string, text: string): Action {
  return {
    plugin: "providers",
    action: "send",
    payload: { ...choice, id, text, requestId: crypto.randomUUID() },
  };
}

export function turnAction(
  id: string,
  turnId: string,
  answer?: { permissionId: string; allow: boolean },
): Action {
  return {
    plugin: "providers",
    action: answer ? "respond" : "cancel",
    payload: { id, turnId, ...answer },
  };
}
