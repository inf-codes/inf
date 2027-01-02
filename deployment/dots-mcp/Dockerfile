FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8
WORKDIR /app
RUN mkdir -p /var/lib/inf-dots && chown bun:bun /var/lib/inf-dots && chmod 0700 /var/lib/inf-dots
COPY plugins/dots/protocol.ts ./protocol.ts
COPY plugins/dots/control/commands.ts plugins/dots/control/tools.ts ./control/
COPY plugins/dots/mcp/device.ts plugins/dots/mcp/oauth.ts plugins/dots/mcp/pages.ts plugins/dots/mcp/protocol.ts plugins/dots/mcp/server.ts plugins/dots/mcp/store.ts ./mcp/
USER bun
ENV INF_DOTS_MCP_DATABASE=/var/lib/inf-dots/broker.sqlite \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
# Verify the restricted context contains every runtime import.
RUN bun --no-env-file -e 'import {startBroker} from "./mcp/server.ts"; const server=startBroker(0); await server.stop()'
CMD ["bun", "--no-env-file", "./mcp/server.ts"]
