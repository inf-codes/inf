# Server plugin SDK

Create a directory under `plugins/`. Put this manifest in `plugin.json`.

```json
{
  "id": "example.titles",
  "version": "0.1.0",
  "entries": { "server": "server.ts" },
  "permissions": ["chats.read"],
  "methods": ["titles"]
}
```

In `server.ts`, export a dispatcher and register the listed methods. Use `server.js` in the manifest for JavaScript. For editor type resolution, declare `"@inf.codes/plugin-sdk": "workspace:*"` in the plugin's package dependencies.

```ts
import { definePlugin, text } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  ctx.rpc.handle("titles", async (input) => {
    const workspaceId = text(input, "workspaceId");
    const chats = await ctx.chats.list({ workspaceId });
    return chats.map((chat) => chat.title);
  });
});
```

Run `bun run build:plugins` at the repository root to assemble the local server catalog. The catalog is loaded when Core opens the profile. For an isolated build of one package, use `bun --no-macros packages/plugin-sdk/build.ts plugins/example`. This writes only the package's `dist/server.js` and `dist/plugin.json`. The current builder accepts the public SDK and relative `.ts` or `.js` modules with explicit extensions inside the plugin directory.

## Invoke a method

With Core running on macOS or Linux, set `PROFILE` to its profile directory and `WORKSPACE_ID` to an existing workspace. The CLI connects to the profile's local Unix socket. It leaves Core and active turns running after it exits.

```sh
bun apps/cli/index.ts --profile "$PROFILE" plugin list
bun apps/cli/index.ts --profile "$PROFILE" plugin info example.titles
bun apps/cli/index.ts --profile "$PROFILE" plugin example.titles titles --workspaceId "$WORKSPACE_ID"
```

Named flags pass strings. Use `--json '{"id":1}'` in place of flags for numbers, booleans, nested objects and arrays. Results go to stdout. Failures produce a JSON error on stderr and a nonzero exit status.

## Runtime contract

The [public types](src/server.ts) describe the method inputs and outputs. A method accepts one object, validates its fields, and returns JSON or a promise for JSON. Throw `PluginError(code, message)` to return a structured error. Core checks every access against the manifest and reports missing permissions as `permission_denied`.

| Permission                           | SDK calls                                                      |
| ------------------------------------ | -------------------------------------------------------------- |
| `projects.write`, `workspaces.write` | `projects.create`, `workspaces.attach`                         |
| `chats.read`, `chats.write`          | `chats.get`, `chats.list` and `chats.create`, `chats.rename`   |
| `messages.read`                      | `messages.list`                                                |
| `turns.read`, `turns.write`          | `turns.get` and `turns.start`, `turns.cancel`, `turns.respond` |
| `provider.run`                       | `providers.register`, `turn.delta` during provider execution   |
| `db.own`                             | `db.run`, `db.get`, `db.all`, `db.batch`                       |
| `values.own`                         | `values.get`, `values.set` scoped to the plugin                |
| `rpc:inf.projects/chat`              | `rpc.call` for exactly that plugin and method                  |

Each invocation starts a fresh QuickJS subprocess. Its JS heap is limited to 32 MiB, stack to 512 KiB, and lifetime to five seconds. The host allows 256 callbacks and JSON frames up to 2 MiB per invocation. A parent callback can finish after the worker deadline. The worker exposes no Bun, Node, filesystem or network API. This stage targets trusted local source and lacks an OS sandbox for untrusted marketplace code.

## Working examples

- [Projects](../../plugins/projects/server.ts) composes project creation, workspace attachment and a first chat. These writes are separate operations.
- [Conversation](../../plugins/conversation/server.ts) selects a provider per chat. Reuse an operation ID only when retrying the same input with the same provider.
- [Test provider](../../plugins/provider-test/server.js) implements a JavaScript adapter. Core invokes its reserved methods for the active turn.
- [Notes](../../plugins/notes/server.ts) uses SQLite, profile values and RPC. Put schema changes in [migrations.ts](../../plugins/notes/migrations.ts) or `migrations.js` as `export const migrations = [...]`. The builder parses a JSON5 array literal without executing code. Use quoted SQL strings, consecutive versions from 1, and append new migrations to preserve existing checksums.
