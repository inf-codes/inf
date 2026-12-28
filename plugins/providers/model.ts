import {
  active,
  type Choice,
  type Model,
  type PermissionMode,
  permissionModes,
  type Question,
  type RunningCommand,
  readTurnPosition,
  type SessionOption,
  type SessionOptions,
  type Subagent,
  type SubagentStep,
  statuses,
  subagentStates,
  subagentStepKinds,
  type Turn,
} from "@inf.codes/plugin-sdk/chat";

export {
  active,
  type Choice,
  type Model,
  type Question,
  type SessionOption,
  type SessionOptions,
  type Subagent,
  type Turn,
} from "@inf.codes/plugin-sdk/chat";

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
  permissionModes?: PermissionMode[];
}

function agentLabel(value: Json | undefined, length: number) {
  return typeof value === "string"
    ? value
        .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "")
        .trim()
        .slice(0, length) || undefined
    : undefined;
}

export function readSubagentStep(
  raw: Json | undefined,
): SubagentStep | undefined {
  if (!isObject(raw) || !tokenCount(raw.id) || !raw.id) return;
  const status = subagentStates.find((s) => s === raw.status);
  const kind = subagentStepKinds.find((k) => k === raw.kind);
  if (!status || !kind) return;
  return { id: raw.id, status, kind, label: agentLabel(raw.label, 512) };
}

export function readSubagents(input: Json | undefined) {
  if (!Array.isArray(input)) return [];
  const agents = new Map<string, Subagent>();
  for (const agent of input) {
    if (
      !isObject(agent) ||
      typeof agent.id !== "string" ||
      !agent.id.trim() ||
      agent.id.length > 256
    )
      continue;
    const status = subagentStates.find((s) => s === agent.status);
    if (!status || agents.has(agent.id)) continue;
    agents.set(agent.id, {
      id: agent.id,
      status,
      position: readTurnPosition(agent.position),
      name: agentLabel(agent.name, 160),
      task: agentLabel(agent.task, 512),
      result: agentLabel(agent.result, 1024),
      step: readSubagentStep(agent.step),
    });
    if (agents.size === 16) break;
  }
  return [...agents.values()];
}

export function readQuestion(raw: Json | undefined): Question | undefined {
  if (!isObject(raw) || typeof raw.id !== "string" || !raw.id) return;
  if (raw.plugin === undefined) return parseFields(raw.id, raw.questions);
  const { plugin } = raw;
  if (
    !isObject(plugin) ||
    !providerId(plugin.id) ||
    !tokenCount(plugin.expiresAt) ||
    !plugin.expiresAt ||
    plugin.expiresAt > 8.64e15
  )
    return;
  // Keep the address of a malformed plugin question so it can be dismissed.
  const form = parseFields(raw.id, raw.questions);
  return {
    id: raw.id,
    plugin: { id: plugin.id, expiresAt: plugin.expiresAt },
    questions: form?.questions ?? [],
  };
}

function parseFields(
  id: string,
  fields: Json | undefined,
): Question | undefined {
  if (!Array.isArray(fields) || !fields.length || fields.length > 10) return;
  const questions: Question["questions"] = [];
  for (const field of fields) {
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
          ...(field.multiSelect !== true &&
            typeof item.preview === "string" &&
            item.preview.length <= 4096 &&
            item.preview.trim() && {
              preview: item.preview,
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
  return { id, questions };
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
    ...(option(model) && {
      model,
      ...(agentLabel(value.modelName, 256) && {
        modelName: agentLabel(value.modelName, 256),
      }),
    }),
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

function readModes(values: Json[]) {
  return permissionModes.filter((mode) => values.includes(mode));
}

// Wire branches owned by the UI store are immutable. Key parsed values by
// those branches, never by an ID that can repeat on another host or group.
const catalogs = new WeakMap<Json[], Provider[]>();
const turns = new WeakMap<Record<string, Json>, Turn>();

export function readProviders(state: AppState, nodeId: string) {
  const data = state.nodes[nodeId]?.snapshot?.plugins.providers;
  if (!isObject(data) || !Array.isArray(data.items)) return [];
  const previous = catalogs.get(data.items);
  if (previous) return previous;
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
        ...(Array.isArray(item.permissionModes) && {
          permissionModes: readModes(item.permissionModes),
        }),
      });
  }
  catalogs.set(data.items, providers);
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
  if (!isObject(raw)) return;
  const previous = turns.get(raw);
  if (previous) return previous;
  const turn = readTurnValue(raw);
  if (turn) turns.set(raw, turn);
  return turn;
}

function tokenCount(value: Json | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function readRunningCommands(input: Json | undefined) {
  if (!Array.isArray(input)) return;
  const commands = new Map<string, RunningCommand>();
  for (const row of input.slice(0, 16)) {
    if (!isObject(row)) continue;
    const { id, startedAt } = row;
    const position = readTurnPosition(row.position);
    const text = agentLabel(row.text, 512);
    if (
      typeof id !== "string" ||
      !id.trim() ||
      id.length > 128 ||
      !tokenCount(startedAt) ||
      !startedAt ||
      !position ||
      !text
    )
      continue;
    const last =
      typeof row.output === "string"
        ? row.output
            .slice(-256)
            .trimEnd()
            .split(/[\r\n]/)
            .at(-1)
        : undefined;
    commands.set(id, {
      id,
      text,
      startedAt,
      position,
      output: agentLabel(last, 256),
    });
  }
  return [...commands.values()];
}

export function readContext(value: Json | undefined, events?: Json[]) {
  let meter = value;
  if ((!isObject(meter) || !tokenCount(meter.used)) && events) {
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (
        isObject(event) &&
        event.kind === "context" &&
        tokenCount(event.used)
      ) {
        meter = event;
        break;
      }
    }
  }
  if (!isObject(meter) || !tokenCount(meter.used)) return;
  return {
    used: meter.used,
    limit: tokenCount(meter.limit) && meter.limit > 0 ? meter.limit : undefined,
  };
}

function readQueue(raw: Json | undefined): Turn["queue"] {
  if (!isObject(raw) || !tokenCount(raw.position) || !raw.position) return;
  const { position, scope, limit, node } = raw;
  if (scope === "coordinator" && providerId(node))
    return { position, scope, node };
  if (
    (scope === "host" || scope === "global") &&
    tokenCount(limit) &&
    limit <= 10000
  )
    return { position, scope, limit };
}

export function readTurnValue(raw: Json | undefined): Turn | undefined {
  if (!isObject(raw) || typeof raw.id !== "string" || !raw.id) return;
  const choice = readChoice(raw);
  const status = statuses.find((name) => name === raw.status);
  if (!choice || !status) return;
  const { tools, permissions } = raw;
  const usage =
    isObject(raw.usage) &&
    typeof raw.usage.input === "number" &&
    typeof raw.usage.output === "number"
      ? { input: raw.usage.input, output: raw.usage.output }
      : undefined;
  // Legacy owners exposed only the requested provider. A queued, cancelled
  // or interrupted request alone cannot establish that it was launched.
  const legacyLaunch =
    raw.lastRunProvider === undefined &&
    status !== "queued" &&
    (status === "running" ||
      status === "waiting" ||
      status === "cancelling" ||
      status === "completed" ||
      usage ||
      (tokenCount(raw.activityRevision) && raw.activityRevision > 0));
  const lastRunProvider = providerId(raw.lastRunProvider)
    ? raw.lastRunProvider
    : legacyLaunch
      ? choice.provider
      : undefined;
  return {
    id: raw.id,
    choice,
    responseFormat:
      raw.providerKind === undefined
        ? undefined
        : raw.providerKind === "codex"
          ? "codex"
          : "standard",
    lastRunProvider,
    permissionMode: permissionModes.find((mode) => raw.permissionMode === mode),
    status,
    queue: status === "queued" ? readQueue(raw.queue) : undefined,
    text: typeof raw.text === "string" ? raw.text : "",
    textStart: tokenCount(raw.textStart) ? raw.textStart : undefined,
    thinking: typeof raw.thinking === "string" ? raw.thinking : "",
    question: readQuestion(raw.question),
    subagents: readSubagents(raw.subagents),
    runningCommands: readRunningCommands(raw.runningCommands),
    activityRevision:
      typeof raw.activityRevision === "number"
        ? raw.activityRevision
        : undefined,
    activities: Array.isArray(raw.activities) ? raw.activities : undefined,
    context: readContext(
      raw.context,
      Array.isArray(raw.activities) ? raw.activities : undefined,
    ),
    retryOf: typeof raw.retryOf === "string" ? raw.retryOf : undefined,
    forkOf: typeof raw.forkOf === "string" ? raw.forkOf : undefined,
    tools: Array.isArray(tools)
      ? tools.flatMap((tool) =>
          isObject(tool) &&
          typeof tool.id === "string" &&
          typeof tool.name === "string" &&
          typeof tool.status === "string"
            ? [
                {
                  id: tool.id,
                  name: tool.name,
                  status: tool.status,
                  position: readTurnPosition(tool.position),
                },
              ]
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
    usage,
    error: typeof raw.error === "string" ? raw.error : undefined,
  };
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

export function sendAction(
  choice: Choice,
  id: string,
  text: string,
  permissionMode?: PermissionMode,
  skills?: { name: string; start: number }[],
): Action {
  const { provider, model, effort, serviceTier, promptMode, sessionOptions } =
    choice;
  return {
    plugin: "providers",
    action: "send",
    payload: {
      provider,
      ...(model && { model }),
      ...(effort && { effort }),
      ...(serviceTier && { serviceTier }),
      ...(promptMode && { promptMode }),
      ...(sessionOptions && { sessionOptions }),
      ...(permissionMode && { permissionMode }),
      ...(skills?.length && { skills }),
      id,
      text,
      requestId: crypto.randomUUID(),
    },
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
