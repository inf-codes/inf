import { createAcp } from "@inf.codes/plugin-sdk/acp";
import { definePlugin } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  const agent = createAcp(ctx, {
    binary: "agent",
    clientInfo: { name: "example.acp", version: "1.0.0" },
  });
  ctx.providers.register(agent.provider);
  ctx.rpc.handle("catalog", agent.catalog);
});
