# Computer Use

Ask an agent to use an open Mac app, for example “Use Computer Use to click Seven in Calculator.” Choose **Allow app in this chat** once. The same provider can then inspect controls, click and enter text across turns in that chat, in any visible window of the approved app process. Switching chats or providers requires separate approval. A new process ID requires a fresh read and approval.

Ask the agent to disconnect the app to end that grant. To revoke every grant yourself, disable **Computer Use** in Plugins. Re-enabling it or restarting Core starts a fresh session. Closing the chat view leaves access active. Stopping a turn cannot undo input already delivered.

## Set up the execution Mac

1. Install a trusted [Cua Driver](https://cua.ai/docs/cua-driver/quickstart) build supporting [individual MCP tools](https://cua.ai/docs/cua-driver/reference/mcp-tools). Inf starts `cua-driver mcp --direct --legacy-mcp` over private stdio. Check macOS Accessibility and Screen Recording permissions for the direct runtime. The plugin never requests a system grant or starts a shared daemon.
2. Use a canonical executable path under a private directory such as your own Applications folder. Core checks the executable and all parent directories. The common symlink in `~/.local/bin` and an admin-group-writable `/Applications` directory do not meet that policy. Verify the executable independently and compute its lowercase digest with `shasum -a 256 /absolute/path/to/cua-driver`.
3. Merge the following record into the array in `<profile>/trusted-binaries.json` on that Mac. Use a private file owned by the profile user with mode `0600`. Replace the path and digest. Review the grant again after changing the executable, plugin version or operation policy.

```json
[
  {
    "plugin": "inf.computer-use",
    "version": "1.0.0",
    "binary": "cua-driver",
    "operation": "mcp",
    "source": "installed",
    "path": "/Users/OWNER/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
    "sha256": "REPLACE_WITH_VERIFIED_SHA256",
    "policy": {
      "args": ["mcp", "--direct", "--legacy-mcp"],
      "mode": "stdio",
      "cwd": "private",
      "timeoutMs": 20000
    }
  }
]
```

4. For a source checkout, run `bun run build:plugins` and restart Core with the updated catalog. Check that Computer Use is enabled. Start a new chat for providers that register tools only when a thread opens.

## Scope and limits

- The trusted server plugin exposes `inf_computer_use` to active providers. Core checks the executable grant on launch. Before prompting, the plugin checks permissions and locally matches window metadata to the requested app. It reads the accessibility tree only after approval. If approval outlasts the driver deadline, repeat the read. No second approval is needed for the same process.
- Approval uses Inf's chat interaction channel. Only allow trusted clients to answer prompts. Any client with permission to answer the interaction can approve. The plugin stores the app name, PID, provider and activation identifier in chat-scoped values. The name and PID are matching hints and cannot authenticate another app's identity.
- Window titles, control labels and input can reach the provider and chat history. Keep sensitive windows closed. Avoid secrets. Known system, browser, terminal and credential apps are filtered by name. Name filters cannot identify every sensitive surface.
- `read` accepts an exact app name and optional title. For several matches it returns up to 32 window summaries from one process. Read again with a title to obtain controls. `click` and `type` require the app, PID, window ID, title, role and label. Input uses one fresh, unique matching control in background mode. Type supports a single literal line in an AXTextField. There is no screenshot, raw coordinate, shell or arbitrary MCP operation. If an effect is uncertain, inspect the window before acting again. `disconnect` accepts the app name alone.
- Run `bun test plugins/computer-use/tests apps/core/tests/computer-use.test.ts` with the server catalog and debug Core binary available. Tests use synthetic sessions and a fake executable.
