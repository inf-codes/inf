import type {
  PluginContext,
  ProviderRequest,
} from "@inf.codes/plugin-sdk/server";
import { providerTools } from "@inf.codes/plugin-sdk/tools";

type Adapter = Awaited<ReturnType<typeof providerTools>>;
type Stream = (tools: Adapter, text: string) => AsyncIterable<string>;

export async function forward(
  ctx: PluginContext,
  input: ProviderRequest,
  stream: Stream,
) {
  const tools = await providerTools(ctx, input);
  try {
    for await (const chunk of stream(tools, input.text)) {
      await tools.delta(chunk);
    }
  } catch (error) {
    await tools.finish(false);
    throw error;
  }
  await tools.finish(true);
  return { status: "completed" } as const;
}
