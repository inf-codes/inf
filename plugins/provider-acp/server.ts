import {
  branchContext,
  definePlugin,
  type Input,
  type NativeStream,
  type PluginContext,
  PluginError,
  type ProviderRequest,
  type ProviderResult,
} from "@inf.codes/plugin-sdk/server";
import { providerTools } from "@inf.codes/plugin-sdk/tools";

function object(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PluginError("acp_protocol", "Expected an ACP object");
  }
  return value as Input;
}

const effortKeys = ["thought_level", "reasoning_effort", "reasoning", "effort"];
const tierKeys = ["speed", "service_tier", "fast"];
const safeOptions = new Set([
  ...effortKeys,
  ...tierKeys,
  "verbosity",
  "thinking",
  "thinking_level",
  "reasoning_summary",
]);
const rows = (v: unknown) =>
  Array.isArray(v) ? v.slice(0, 512).map(object) : [];
function choices(option: Input) {
  return rows(option.options)
    .flatMap((o) => (Array.isArray(o.options) ? rows(o.options) : [o]))
    .slice(0, 512)
    .flatMap((row) =>
      typeof row.value === "string" && row.value && row.value.length <= 192
        ? [
            {
              value: row.value,
              name: typeof row.name === "string" ? row.name : row.value,
            },
          ]
        : [],
    );
}
function config(session: Input, keys: string[]) {
  return rows(session.configOptions).find(
    (row) =>
      typeof row.id === "string" &&
      (keys.includes(row.id) ||
        (typeof row.category === "string" && keys.includes(row.category))),
  );
}
function catalog(session: Input) {
  const model = config(session, ["model"]);
  const legacy = object(session.models ?? {});
  const current = model?.currentValue ?? legacy.currentModelId;
  const models = model ? choices(model) : [];
  if (!models.length)
    for (const m of rows(legacy.availableModels)) {
      if (typeof m.modelId === "string" && m.modelId)
        models.push({
          value: m.modelId,
          name: typeof m.name === "string" ? m.name : m.modelId,
        });
    }
  const sessionOptions = rows(session.configOptions).flatMap((o) => {
    const { id, currentValue } = o;
    if (
      typeof id !== "string" ||
      !safeOptions.has(id) ||
      (typeof currentValue !== "boolean" && typeof currentValue !== "string")
    )
      return [];
    return [
      {
        id,
        name: typeof o.name === "string" ? o.name : id,
        currentValue,
        options: o.type === "boolean" ? undefined : choices(o),
      },
    ];
  });
  return models.map((m) => ({
    id: m.value,
    name: m.name,
    default: m.value === current,
    ...(m.value === current ? { sessionOptions } : {}),
  }));
}

type Rpc = (method: string, params: Input) => Promise<Input>;
async function initialize(request: Rpc) {
  const init = await request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: "inf.provider-acp", version: "0.1.0" },
  });
  if (init.protocolVersion !== 1)
    throw new PluginError("acp_version", "Agent does not support ACP v1");
  return object(init.agentCapabilities);
}
async function configure(
  request: Rpc,
  sessionId: string,
  session: Input,
  input: ProviderRequest,
) {
  const invalid = () =>
    new PluginError("invalid_params", "Unsupported ACP session option");
  async function select(option: Input | undefined, value: string | boolean) {
    if (
      !option ||
      (option.type === "boolean"
        ? typeof value !== "boolean"
        : !choices(option).some((o) => o.value === value))
    )
      throw invalid();
    if (option.currentValue === value) return;
    const next = await request("session/set_config_option", {
      sessionId,
      configId: option.id,
      value,
    });
    if (Array.isArray(next.configOptions))
      session.configOptions = next.configOptions;
  }
  if (input.model) {
    const option = config(session, ["model"]);
    if (option) await select(option, input.model);
    else if (object(session.models ?? {}).currentModelId !== input.model) {
      if (!catalog(session).some((m) => m.id === input.model)) throw invalid();
      await request("session/set_model", { sessionId, modelId: input.model });
    }
  }
  if (input.effort) await select(config(session, effortKeys), input.effort);
  if (input.serviceTier) {
    const option = config(session, tierKeys);
    await select(
      option,
      option?.type === "boolean"
        ? input.serviceTier === "fast"
        : input.serviceTier,
    );
  }
  for (const [key, value] of Object.entries(input.sessionOptions ?? {})) {
    if (!safeOptions.has(key)) throw invalid();
    await select(
      rows(session.configOptions).find((row) => row.id === key),
      value,
    );
  }
}

// The adapter owns JSON-RPC, including requests from the agent. No filesystem,
// terminal, tool approval or authentication capabilities are advertised.
function connection(
  stream: NativeStream,
  ctx: PluginContext,
  commands: { name: string; description: string }[] = [],
  reply?: Awaited<ReturnType<typeof providerTools>>,
) {
  let seq = 0;
  return async (method: string, params: Input) => {
    const id = ++seq;
    let configOptions: unknown;
    let textOnly = true;
    await stream.write({ jsonrpc: "2.0", id, method, params });
    while (true) {
      const frame = await stream.read();
      if (frame.jsonrpc !== "2.0")
        throw new PluginError("acp_protocol", "Expected JSON-RPC 2.0");
      if (typeof frame.method === "string") {
        if (frame.id !== undefined) {
          const reply =
            frame.method === "session/request_permission"
              ? { result: { outcome: { outcome: "cancelled" } } }
              : {
                  error: { code: -32601, message: "Unsupported client method" },
                };
          await stream.write({ jsonrpc: "2.0", id: frame.id, ...reply });
        } else if (
          frame.method === "session/update" &&
          method !== "session/prompt"
        ) {
          const event = object(frame.params);
          if (params.sessionId && event.sessionId !== params.sessionId)
            continue;
          const update = object(event.update);
          if (
            update.sessionUpdate === "config_option_update" &&
            Array.isArray(update.configOptions)
          )
            configOptions = update.configOptions;
          if (update.sessionUpdate === "available_commands_update") {
            commands.length = 0;
            for (const command of rows(update.availableCommands))
              if (
                typeof command.name === "string" &&
                /^[\w.-]{1,120}$/.test(command.name)
              )
                commands.push({
                  name: command.name,
                  description:
                    typeof command.description === "string"
                      ? command.description.slice(0, 512)
                      : "",
                });
          }
        } else if (
          frame.method === "session/update" &&
          method === "session/prompt"
        ) {
          const event = object(frame.params);
          if (event.sessionId !== params.sessionId) continue;
          const update = object(event.update);
          if (
            update.sessionUpdate === "tool_call" ||
            update.sessionUpdate === "tool_call_update"
          )
            textOnly = false;
          if (
            (update.sessionUpdate === "tool_call" ||
              update.sessionUpdate === "tool_call_update") &&
            typeof update.toolCallId === "string"
          ) {
            const details = rows(update.content).flatMap((part) => {
              if (
                part.type === "content" &&
                part.content &&
                object(part.content).type === "text"
              )
                return [String(object(part.content).text ?? "")];
              if (part.type === "diff")
                return [
                  String(part.path) +
                    "\n-" +
                    String(part.oldText ?? "")
                      .split("\n")
                      .join("\n-") +
                    "\n+" +
                    String(part.newText ?? "")
                      .split("\n")
                      .join("\n+"),
                ];
              return [];
            });
            await ctx.turn.report({
              activity: {
                id: update.toolCallId,
                kind:
                  update.kind === "execute"
                    ? "Command"
                    : update.kind === "edit"
                      ? "Changes"
                      : "Tool",
                detail: details.join("\n").slice(0, 8000) || undefined,
                paths: rows(update.locations)
                  .flatMap((l) =>
                    typeof l.path === "string" ? [l.path.slice(0, 512)] : [],
                  )
                  .slice(0, 32),
                title:
                  typeof update.title === "string"
                    ? update.title
                    : "Agent tool",
                status:
                  typeof update.status === "string" ? update.status : undefined,
              },
            });
          }
          if (update.sessionUpdate !== "agent_message_chunk") continue;
          const content = object(update.content);
          if (content.type !== "text") textOnly = false;
          if (
            content.type === "text" &&
            typeof content.text === "string" &&
            content.text
          ) {
            await reply?.delta(content.text);
          }
        }
        continue;
      }
      if (frame.id !== id)
        throw new PluginError("acp_protocol", "Unexpected response ID");
      if (frame.error) {
        const code = object(frame.error).code;
        throw new PluginError(
          "acp_error",
          `Agent rejected ${method}${typeof code === "number" ? ` (${code})` : ""}`,
        );
      }
      const response = object(frame.result ?? {});
      if (method === "session/prompt" && response.stopReason === "end_turn")
        await reply?.finish(textOnly);
      if (!response.configOptions && configOptions)
        response.configOptions = configOptions;
      return response;
    }
  };
}

async function prompt(
  ctx: PluginContext,
  input: ProviderRequest,
): Promise<ProviderResult> {
  const agent = await ctx.process.spawn({
    binary: "agent",
    operation: "session",
  });
  try {
    let session: Input;
    const tools = await providerTools(ctx, input, () => catalog(session));
    const request = connection(agent, ctx, [], tools);
    const capabilities = await initialize(request);
    const canLoad = capabilities.loadSession === true;
    if (
      input.attachments?.some((file) => file.mime !== "text/plain") &&
      (!capabilities.promptCapabilities ||
        object(capabilities.promptCapabilities).image !== true)
    ) {
      throw new PluginError(
        "unsupported",
        "This ACP agent does not accept images",
      );
    }
    const key = {
      scope: "chat",
      id: input.chatId,
      key: "acpSessionId",
    } as const;
    const previous = canLoad ? await ctx.values.get(key) : null;
    const setup = { cwd: agent.cwd, mcpServers: [] };
    let sessionId = previous?.value;
    if (typeof sessionId === "string" && sessionId) {
      // Ignore replayed message history during load. Never retry a failed prompt.
      session = await request("session/load", { ...setup, sessionId });
    } else {
      const created = await request("session/new", setup);
      if (typeof created.sessionId !== "string" || !created.sessionId.trim())
        throw new PluginError("acp_protocol", "Missing session ID");
      session = created;
      sessionId = created.sessionId;
      if (canLoad)
        await ctx.values.set({
          ...key,
          value: sessionId,
          expectedRevision: previous?.revision ?? 0,
        });
    }
    await configure(request, sessionId as string, session, input);
    if (input.model) await ctx.turn.report({ model: input.model });
    await agent.cancelWith({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId },
    });
    const result = await request("session/prompt", {
      sessionId,
      prompt: [
        ...(!previous && input.history?.length
          ? [{ type: "text", text: branchContext(input) }]
          : []),
        ...(input.attachments ?? []).map((file) =>
          file.mime === "text/plain"
            ? { type: "text", text: file.name + "\n" + file.content }
            : { type: "image", mimeType: file.mime, data: file.data },
        ),
        { type: "text", text: input.text },
        ...(tools.instructions
          ? [{ type: "text", text: tools.instructions }]
          : []),
      ],
    });
    if (result.stopReason !== "end_turn")
      throw new PluginError(
        "acp_stopped",
        "Agent stopped without completing the prompt",
      );
    return { status: "completed" };
  } finally {
    await agent.stop();
  }
}

export default definePlugin((ctx) => {
  ctx.rpc.handle("catalog", async () => {
    const agent = await ctx.process.spawn({
      binary: "agent",
      operation: "catalog",
    });
    try {
      const commands: { name: string; description: string }[] = [];
      const request = connection(agent, ctx, commands);
      const capabilities = await initialize(request);
      const available = object(capabilities.sessionCapabilities ?? {}).options;
      const options =
        available === true || (!!available && typeof available === "object");
      const session = await request(
        options ? "session/options" : "session/new",
        options ? { cwd: agent.cwd } : { cwd: agent.cwd, mcpServers: [] },
      );
      return { models: catalog(session), commands };
    } finally {
      await agent.stop();
    }
  });
  ctx.providers.register({
    run: (input) => prompt(ctx, input),
    respond() {
      throw new PluginError(
        "unsupported",
        "This adapter does not request interactive input",
      );
    },
  });
});
