# Inf Control

Inf Control is an optional [combined plugin](../../packages/plugin-sdk/README.md#release-a-server-and-ui-together). [One manifest](plugin.json) describes the server, migrations, tool, worker and React views. Its ID is `inf.inf-control`. Turn it on or off in **Plugins** on the selected computer.

## Use it

- Ask the agent to delegate work to an existing chat or start a new worker. For example, ask it to have a separate chat inspect a failing test and report its findings. Each delivery starts a model turn and may cost money.
- A new worker started in the same workspace appears as a subchat of the assigning chat. Workers in another worktree appear under that workspace. Sending work to an existing chat keeps its position in the sidebar.
- Open **Chat tasks** above the composer to see assignments and replies grouped by task. Expand **Details** for delivery information. You can jump to the other chat, reply or stop the chain from the side panel. A completed delivery means a turn ran. A worker reports completion by calling `reply` with `final: true` during its assigned turn.
- To see how chats are connected, enable [Agent Graph](../agent-graph/README.md) in **Plugins**. This separate plugin is off by default. When enabled, it adds shortcuts to the sidebar, **Chat tasks** and **Settings → Inf Control**.
- In **Settings → Inf Control**, set the per-request message limit to off, 4, 8, 16 or unlimited (default). The original assignment, follow-ups and replies share a one-hour deadline. Up to 64 deliveries can be active per profile and 12 per recipient. Changing the limit invalidates the previous chains.
- Auto-archive applies only to worker chats created with this option on. It waits for the final report, a quiet chain and completed turns. Pinning or changing the chat can prevent archiving.

## Agent tool

Type `$` in the composer and choose **delegate**. For example, send `$inf.inf-control:delegate Ask a separate chat to review the failing test and report its findings.` The [skill](skills/delegate/SKILL.md) explains how to assign work, handle a pending review and send a final report with the existing `inf_control` tool.

Ask the agent explicitly to use `inf_control`. Codex can call a dynamic tool. Providers without native tool support use the [text adapter](../../packages/plugin-sdk/src/tools.ts). Review any proposed action in the originating chat. Explicit worktree selection or creation, archiving the current chat and certain fallback actions require confirmation. A changed target or an expired proposal requires a fresh review.

| Actions                                                          | Scope                                                                                                                                     |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `list`, `info`, `projects`, `worktrees`, `providers`, `models`   | Discover targets on this computer. Chat results expose headers and scoped references.                                                     |
| `create`, `rename`, `open`, `pin`, `unpin`, `archive`, `restore` | Manage chats. Use a scoped ID, an unambiguous title or `current`. Open a returned link to navigate.                                       |
| `start`, `send`, `reply`, `tasks`                                | Assign a new chat, contact an existing one, report to the other participant and page through deliveries with `nextOffset` (12 at a time). |

For a Git project, `create` and `start` accept an existing worktree reference or `new:slug`. The review shows the proposed path and branch. Send a self-contained assignment. Chat history and private instructions are not forwarded automatically.

For [Freehand](../provider-freehand), use `provider: "freehand"`. To choose a model, call `models` with that provider and pass the returned model ID as `model` to `create` or `start`. Inf Control remembers this choice for the first delivery to an empty chat. Follow-ups use the model from the latest turn.

Inf asks for full access before each delivery to Freehand, including follow-ups and replies. The approval applies to that message only. Freehand can run commands and modify files outside the workspace without further prompts.

A SQLite database stores settings, assignments, delivery history and pending reviews. The worker reconciles queued deliveries and checks for cancellation, changes to the receiving chat and expiry. After disabling the plugin or restarting Core, old session approvals and chains cannot authorize new deliveries.

## Verify

From the repository root, build the server and frontend, then run `bun test ./apps/core/tests/inf-control.test.ts ./packages/ui-runtime/tests/inf-control.browser.ts` with Chrome installed. Run `bun run plugin:pack plugins/inf-control` to sign both parts for a trusted catalog.
