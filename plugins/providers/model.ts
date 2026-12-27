import {
  type Action,
  type AppState,
  isObject,
  type Json,
} from "@inf.codes/plugin-sdk";

export interface Provider {
  id: string;
  name: string;
  kind: "codex" | "claude" | "acp";
  available: boolean;
  enabled: boolean;
}

export type Choice = {
  provider: string;
  model?: string;
  effort?: string;
  serviceTier?: string;
};

export interface Model {
  id: string;
  name: string;
  default: boolean;
  efforts: string[];
  serviceTiers: string[];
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

export interface Turn {
  id: string;
  choice: Choice;
  status: (typeof statuses)[number];
  text: string;
  thinking: string;
  tools: { id: string; name: string; status: string }[];
  permissions: { id: string; tool: string; description: string }[];
  usage?: { input: number; output: number };
  error?: string;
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

export function readChoice(value: Json | undefined): Choice | null {
  if (!isObject(value) || !providerId(value.provider)) return null;
  const { provider, model, effort, serviceTier } = value;
  return {
    provider,
    ...(option(model) && { model }),
    ...(option(effort, 64) && { effort }),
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
      (kind === "codex" || kind === "claude" || kind === "acp") &&
      typeof available === "boolean" &&
      typeof enabled === "boolean"
    )
      providers.push({ id, name, kind, available, enabled });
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
