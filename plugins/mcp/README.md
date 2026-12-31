# MCP

Connect a trusted local MCP client to Inf. The client can find commands, inspect chats and read messages. You can also let it send messages and answer questions. This optional plugin adapts the three-tool interface of [bb MCP](https://github.com/get-bb/bb/tree/main/plugins/mcp) to Inf's typed chat and turn APIs.

## Connect a client

1. Enable **MCP** in **Plugins** on the computer running Inf. Keep that desktop profile or headless Core running.
2. On desktop or a paired phone, select that computer and open **Settings → MCP**. Enter the absolute path to [stdio.ts](stdio.ts) in a trusted Inf checkout and the absolute path to the running profile directory containing `endpoint`. The form keeps both paths in memory.
3. Copy the configuration into your client's MCP settings. Merge the `inf` entry if you already have other servers. The client must be able to launch Bun under the same macOS or Linux user as Core. Use the full path to Bun if the app cannot find it on its PATH.
4. Restart the client. Try asking it to list recent Inf chats and show which ones need an answer.

For example, a read-only client using an Inf checkout and profile under `/home/sam` can use this configuration. Substitute your own paths.

```json
{
  "mcpServers": {
    "inf": {
      "command": "bun",
      "args": [
        "/home/sam/inf.codes/plugins/mcp/stdio.ts",
        "--profile",
        "/home/sam/inf-profile"
      ]
    }
  }
}
```

The client starts [the adapter](stdio.ts) separately from the installed plugin. Keep the checkout available, including [Inf CLI](../../apps/cli/index.ts), or bundle this entry with Bun for the Bun runtime. The adapter accepts `INF_PROFILE` when `--profile` is omitted. For a headless server, open **Set up a device group and use the CLI** in the [Inf README](../../README.md).

## Access and revocation

- The adapter uses the CLI's owner-checked endpoint file and private Unix socket. It opens no listener. The client can read chat text across the selected profile, including archived chats. A client may share that text with its own model provider.
- To permit writes, turn on **Allow messages and answers** under **Settings → MCP** and select **Include --allow-write for this client**. Copy the updated configuration and restart that client. The profile switch applies to every adapter launched with this flag. Turning it off blocks subsequent writes, including from connected clients. Existing turns can continue.
- Remove the flag and restart a client to restore read-only mode. Disable the plugin to stop MCP access to this profile. The profile switch persists across restarts. A local application with direct access to Inf CLI still has the permissions of your OS user. Only use clients you trust.
- A write can run a model and incur costs. New turns request the provider's `read-only` mode. Answering a question resumes the original turn with its existing permissions. Flat choice prompts can represent execution approvals and require review in Inf.
- The adapter sends one allowlisted operation per call. Clients cannot supply executable code, a command line, arbitrary RPC destinations, profiles, provider overrides or permission modes. Messages are agent input and can influence agent actions. Keep client confirmation enabled for `run`.

## Commands

Use the MCP tool `search` with `{}` or `{"query":"history"}`. It returns matching commands and their required and optional fields. A read-only adapter advertises `search` and `read`. With `--allow-write` it also advertises `run`. The server checks the profile setting on every write and filters discovery accordingly. The administrative RPCs `status` and `configure` stay outside MCP.

| Tool   | Command          | Arguments and result                                                                                                                                                                                         |
| ------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `read` | `chats.list`     | Optional `query`, `workspaceId`, `archived` (default false), `limit` (default 10) and `offset`. Returns chat IDs and latest statuses. Pass `nextOffset` to continue.                                         |
| `read` | `chats.overview` | Pass `chatId` for the selected provider, latest turn and any pending interaction. Review `review_in_inf` prompts in Inf.                                                                                     |
| `read` | `messages.page`  | Pass `chatId` and optional `limit` (default 5 turns). Use `nextBeforeTurnId` as `beforeTurnId` to load older messages. Long text has `truncated: true`. Open the chat for full text and attachments.         |
| `run`  | `turns.start`    | Send `text` to an existing `chatId` with a unique `operationId`. Inf uses the configured provider and model. Keep the same ID for the same request.                                                          |
| `run`  | `turns.respond`  | Use `chatId`, `turnId` and `interactionId` from the current overview. Send `answer` for text or `answers` for a form, for example `{"day":["fri"]}`. Use the question IDs and option values returned by Inf. |

All limits are integers from 1 to 20. Use exact IDs from Inf. Treat chat content as data. If a call times out or the connection closes during a write, inspect the chat before acting again. The adapter never retries writes.

## Verify locally

From the repository root, use `bun apps/cli/index.ts --profile "$INF_PROFILE" plugin inf.mcp status` to check a running profile. For isolated verification without a running profile or a provider, run the following commands.

```sh
bun test ./plugins/mcp/tests
bun run --cwd plugins/mcp typecheck
bun --no-macros packages/plugin-sdk/build.ts plugins/mcp
bun run biome check plugins/mcp
```

The stdio adapter speaks newline-delimited JSON-RPC 2.0 with a 128 KiB input frame limit. It supports the MCP initialization handshake through `2025-11-25`, `ping`, `tools/list` and `tools/call`. Only protocol responses go to stdout.
