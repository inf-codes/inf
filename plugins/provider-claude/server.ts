import {
  attachmentValue,
  branchContext,
  definePlugin,
  type Input,
  type PluginContext,
  PluginError,
  type ProviderRequest,
  type ProviderResult,
} from "@inf.codes/plugin-sdk/server";
import { providerTools } from "@inf.codes/plugin-sdk/tools";

function object(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PluginError("claude_protocol", "Expected a Claude stream event");
  }
  return value as Input;
}

function record(value: unknown): value is Input {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Context occupancy is the last top-level message, not the sum of all
// requests in a result. The three Claude input counters are disjoint.
function contextUsage(frame: Input, model: string, last?: Input) {
  const models = record(frame.modelUsage) ? frame.modelUsage : {};
  const keys = Object.keys(models);
  const id = model || (keys.length === 1 ? keys[0] : "");
  const row = models[id];
  const single = keys.length <= 1 && (frame.num_turns ?? 1) === 1;
  const usage =
    last ?? (single && record(frame.usage) ? frame.usage : undefined);
  const totals = single && record(row) ? row : {};
  const raw = usage ? usage.input_tokens : totals.inputTokens;
  const read =
    (usage ? usage.cache_read_input_tokens : totals.cacheReadInputTokens) ?? 0;
  const write =
    (usage
      ? usage.cache_creation_input_tokens
      : totals.cacheCreationInputTokens) ?? 0;
  const output = usage ? usage.output_tokens : totals.outputTokens;
  const limit = record(row) && count(row.contextWindow) ? row.contextWindow : 0;
  if (!count(raw) || !count(read) || !count(write) || !count(output)) return;
  const input = raw + read + write;
  const used = input + output;
  if (count(used)) return { used, limit, input, output };
}

// Execute one isolated print-mode request. The prompt travels over stdin even
// when it starts with a dash or contains newlines and shell punctuation.
async function prompt(
  ctx: PluginContext,
  input: ProviderRequest,
): Promise<ProviderResult> {
  const tools = await providerTools(ctx, input);
  const { policy, prefixes } = tools.context();
  const claude = await ctx.process.spawn({
    binary: "claude",
    operation: "prompt",
  });
  try {
    await claude.write({
      type: "user",
      session_id: "",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [
          // The CLI can cache this stable prefix across isolated print calls.
          // Keep the request, attachments, skills, notes and nonce after it.
          ...(policy
            ? [
                {
                  type: "text",
                  text: policy,
                  cache_control: { type: "ephemeral" },
                },
              ]
            : []),
          ...(input.history?.length
            ? [{ type: "text", text: branchContext(input) }]
            : []),
          ...(input.attachments ?? []).map((file) =>
            file.mime === "text/plain"
              ? { type: "text", text: attachmentValue(file, file.name + "\n") }
              : {
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: file.mime,
                    data: attachmentValue(file),
                  },
                },
          ),
          ...tools.skillPrompt,
          { type: "text", text: input.text },
          ...(prefixes ? [{ type: "text", text: prefixes }] : []),
        ],
      },
    });
    await claude.closeInput();
    let streamed = false;
    let complete = true;
    let model = "";
    let last: Input | undefined;
    while (true) {
      const frame = await claude.read();
      // The CLI can retry an interrupted stream before the next response.
      // Keep transient retries before output, never replay a partial answer.
      if (streamed && frame.type === "system" && frame.subtype === "api_retry")
        throw new PluginError(
          "response_interrupted",
          "Claude lost the stream after partial output",
        );
      if (
        frame.type === "system" &&
        frame.subtype === "init" &&
        typeof frame.model === "string"
      ) {
        model = frame.model;
      } else if (frame.type === "stream_event" && !frame.parent_tool_use_id) {
        const event = object(frame.event);
        if (event.type === "message_start" && record(event.message)) {
          if (typeof event.message.model === "string")
            model = event.message.model;
          last = record(event.message.usage) ? event.message.usage : undefined;
        }
        if (event.type === "message_delta") {
          if (last && record(event.usage)) last = { ...last, ...event.usage };
          const reason = object(event.delta).stop_reason;
          if (reason && reason !== "end_turn") complete = false;
        }
        if (event.type === "content_block_start") {
          const block = object(event.content_block);
          if (block.type === "tool_use") complete = false;
          if (
            block.type === "tool_use" &&
            typeof block.name === "string" &&
            typeof block.id === "string"
          )
            await ctx.turn.report({
              activity: { id: block.id, kind: "Tool", title: block.name },
            });
        }
        if (event.type !== "content_block_delta") continue;
        const delta = object(event.delta);
        if (
          delta.type === "text_delta" &&
          typeof delta.text === "string" &&
          delta.text
        ) {
          await tools.delta(delta.text);
          streamed = true;
        }
      } else if (frame.type === "control_request") {
        throw new PluginError(
          "unsupported",
          "Claude requested unsupported interactive input",
        );
      } else if (frame.type === "result") {
        if (frame.subtype !== "success" || frame.is_error) {
          throw new PluginError(
            "claude_failed",
            "Claude did not complete the prompt",
          );
        }
        if (!streamed && typeof frame.result === "string" && frame.result) {
          await tools.delta(frame.result);
        }
        const usage = contextUsage(frame, model, last);
        if (usage || model)
          await ctx.turn.report({
            usage,
            model: model.trim() && model.length <= 192 ? model : undefined,
          });
        await tools.finish(
          complete &&
            (!frame.stop_reason || frame.stop_reason === "end_turn") &&
            typeof frame.result === "string",
          typeof frame.result === "string" ? frame.result : undefined,
        );
        return { status: "completed" };
      }
    }
  } finally {
    await claude.stop();
  }
}

export default definePlugin((ctx) => {
  ctx.providers.register({
    run: (input) => prompt(ctx, input),
    respond() {
      throw new PluginError(
        "unsupported",
        "Print mode does not request interactive input",
      );
    },
  });
});
