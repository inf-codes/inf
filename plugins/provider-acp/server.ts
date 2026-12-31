import { createAcp } from "@inf.codes/plugin-sdk/acp";
import { definePlugin } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  const acp = createAcp(ctx, {
    binary: "agent",
    clientInfo: { name: "inf.provider-acp", version: "0.1.0" },
  });
  ctx.providers.register(acp.provider);
  ctx.rpc.handle("catalog", acp.catalog);
});
