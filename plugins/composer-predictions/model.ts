import { type AppState, isObject, type Json } from "@inf.codes/plugin-sdk";

export const plugin = "composer-predictions";
export const providers = {
  codex: "Codex",
  "claude-code": "Claude (API)",
} as const;
export type Provider = keyof typeof providers;
export type Selection = { provider: Provider; model: string };
export type Configuration = {
  enabled: boolean;
  contextCharacters: number;
  selection: Selection | null;
  revision: number;
  change: number;
  changedGeneration?: string;
};

export function scopeOf(state: AppState, nodeId: string) {
  const settings = state.nodes[nodeId]?.snapshot?.plugins.settings;
  return isObject(settings) &&
    typeof settings.scope === "string" &&
    /^[a-f0-9]{64}$/.test(settings.scope)
    ? settings.scope
    : "";
}

export function supported(id: unknown): id is Provider {
  return typeof id === "string" && Object.hasOwn(providers, id);
}

export function budget(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 4000 &&
    value <= 120000
  );
}

export function modelId(value: unknown): value is string {
  return (
    typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(value)
  );
}

export function configuration(
  raw: Json | undefined,
): Configuration | undefined {
  if (
    !isObject(raw) ||
    typeof raw.enabled !== "boolean" ||
    !budget(raw.contextCharacters) ||
    typeof raw.revision !== "number" ||
    !Number.isSafeInteger(raw.revision) ||
    raw.revision < 0 ||
    typeof raw.change !== "number" ||
    !Number.isSafeInteger(raw.change) ||
    raw.change < 0
  )
    return;
  const { selection, enabled, contextCharacters, revision, change } = raw;
  if (
    selection !== null &&
    (!isObject(selection) ||
      !supported(selection.provider) ||
      !modelId(selection.model))
  )
    return;
  return {
    selection: selection as Selection | null,
    enabled,
    contextCharacters,
    revision,
    change,
    changedGeneration:
      typeof raw.changedGeneration === "string"
        ? raw.changedGeneration
        : undefined,
  };
}

export function connected(state: AppState, nodeId: string, provider: string) {
  const value = state.nodes[nodeId]?.snapshot?.plugins.providers;
  return (
    supported(provider) &&
    isObject(value) &&
    Array.isArray(value.items) &&
    value.items.some(
      (item) =>
        isObject(item) &&
        item.id === provider &&
        item.kind === (provider === "codex" ? "codex" : "claude") &&
        item.enabled === true &&
        item.available === true &&
        item.bridge === true,
    )
  );
}

export function suggestion(value: Json) {
  if (
    !isObject(value) ||
    value.status !== "ready" ||
    typeof value.generation !== "string" ||
    !value.generation ||
    typeof value.suggestion !== "string" ||
    !value.suggestion.trim() ||
    value.suggestion.trim() !== value.suggestion ||
    Array.from(value.suggestion).length > 240 ||
    /[\p{Cc}\p{Cf}\u2028\u2029\ufffc]|(?:^|\s)[@$/]/u.test(value.suggestion)
  )
    return;
  return { generation: value.generation, text: value.suggestion };
}
