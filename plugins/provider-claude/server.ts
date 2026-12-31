import {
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

// Execute one isolated print-mode request. The prompt travels over stdin even
// when it starts with a dash or contains newlines and shell punctuation.
async function prompt(
  ctx: PluginContext,
  input: ProviderRequest,
): Promise<ProviderResult> {
  const tools = await providerTools(ctx, input);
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
          ...(input.history?.length
            ? [{ type: "text", text: branchContext(input) }]
            : []),
          ...(input.attachments ?? []).map((file) =>
            file.mime === "text/plain"
              ? { type: "text", text: file.name + "\n" + file.content }
              : {
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: file.mime,
                    data: file.data,
                  },
                },
          ),
          ...tools.skillPrompt,
          { type: "text", text: input.text },
          ...(tools.instructions
            ? [{ type: "text", text: tools.instructions }]
            : []),
        ],
      },
    });
    await claude.closeInput();
    let streamed = false;
    let complete = true;
    while (true) {
      const frame = await claude.read();
      if (frame.type === "stream_event" && !frame.parent_tool_use_id) {
        const event = object(frame.event);
        if (event.type === "message_delta") {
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
