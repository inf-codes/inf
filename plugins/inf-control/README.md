# Inf Control and Worktrees

[Inf Control](https://docs.inf.codes/en/inf-control) and
[Worktrees](https://docs.inf.codes/en/worktrees) are independent optional
built-ins. They start enabled. The owner's catalog, group identity and local
IDs determine the available actions.

## Provider integration

The runtime offers one `inf_control` tool in ordinary interactive turns.
[The schema](schema.json) describes the action names and
[the Rust contract](contract.rs) rejects missing, extra or incompatible
fields for each action. Chat and project IDs returned to models are scoped
references. An exact title must be unique. A model can see headers, available
models, project names and task status. It cannot request a transcript, proof,
path, arbitrary host method or permission change through this tool.

| Transport                                                                   | Entry point                                   |
| --------------------------------------------------------------------------- | --------------------------------------------- |
| Codex app-server, direct or bridged                                         | Dynamic tool tied to the live thread and turn |
| Claude Code bridge                                                          | SDK MCP channel                               |
| Pi bridge                                                                   | Provider extension channel                    |
| opencode, omp, Grok Build, Hermes Agent, Antigravity and fx ACP bridges     | MCP server advertised to the client           |
| Direct Claude, direct ACP, clients missing a tool or using an older catalog | Single-request fallback in the current turn   |

The client must actually expose the advertised tool to its model. A bridge
cannot force a client to support MCP. The fallback uses a fresh turn marker
and a whole, single-line final answer. It is unavailable to scheduled jobs.
Quoted text, code blocks, truncated provider replies and stored transcripts
cannot trigger it. A fallback lookup displays its result in Inf. Other
fallback chat changes require a review, except for task messages governed
by the user's sending policy.

## Host boundaries

- The owner resolves the project and provider. Chat creation and edits share
  the normal chat transactions. A durable receipt binds the operation to the
  original request across retries. A local button opens a result on one client.
- A task is a directed conversation between two chat IDs. Only the explicit
  message and its origin go to the recipient. The worker can report back.
  The coordinator can address a follow-up to a task from the same chain.
  Delegated turns have no Inf CLI binding or additional Inf tools. The
  receiving provider keeps its own session and ordinary safety controls.
- The owner persists each delivery before admission, waits for a busy chat,
  and checks its project, agent, checkout and conversation position again.
  Startup marks unfinished entries interrupted. There is no replay of an
  uncertain provider call.
- Only a worker replying to its assigned task can set `final: true`. The
  host binds that report to its sending turn. A follow-up supersedes it.
  If the coordinator requests more work but the request is rejected, the
  worker stays open for manual review.
  Delivery status alone cannot close a task. When auto-archive is enabled,
  `start` enrolls the new chat in a connection-local table. After the queue
  drains, the owner checks both turns and the latest delivery in the normal
  archive transaction. Manual changes, restoring a chat, disabling the
  preference or restarting the owner revoke eligibility.
- `configure` accepts either `limit` or `autoArchive` with the existing
  node, scope, epoch and revision. Only a limit change increments the grant
  epoch. `archiveRevision` records the last preference change so unrelated
  delivery updates cannot invalidate either choice.
- Worktrees can start an empty chat independently. An agent selecting or
  creating a checkout must first obtain a user decision in Inf. Only the
  owner can resolve the selected repository, create a sibling checkout and
  register its canonical path. Reconnecting clients can read a pending
  result with an in-memory lookup ID. The decision proof stays in the
  original dialog. Worktrees offers no checkout removal action.
- The built-in UI reads authenticated proposals and stop previews.
  These methods are unavailable to third-party plugins and the agent RPC
  interface. Disabling a plugin invalidates its outstanding decisions.

## Message limits

The owner advertises `supportsUnlimited: true` and accepts `limit` values
`0` (off), `4`, `8`, `16` and `"unlimited"` (default). The last option removes
the count check. All tasks, questions and replies from a request share its
one-hour deadline. Each delivery runs a model and may cost money. The
64 active deliveries per owner, provider concurrency and per-chat queue
still apply. A reply never starts a new chain.

Only a change of limit advances `epoch` and invalidates earlier grants.
Delivery updates advance `revision` without invalidating a pending limit
choice. On upgrade, the old default is identifiable by `epoch: 0` and
`limit: 8`, even after deliveries or archive preference changes. A switch
back to 8 has a positive epoch. Migration leaves existing tickets and
grants untouched.

New clients offer only numeric choices on old owners. An older client
cannot display a node's Unlimited policy or stop its unlimited chains.
After a switch to a numeric policy, legacy inbox requests receive only
numeric history. New clients send `includeUnlimited: true` to a supporting
owner to read both kinds. The `tasks` tool and inbox return up to 12 items
per page, with `used`, the original `limit`, and `expiresAt` in Unix milliseconds.
Use `nextOffset` to fetch older messages.

## Agent Graph

The built-in page calls the read-only [graph query](graph.rs) on the
selected owner. The request binds the node, group scope, installation and
policy epoch. The owner checks the current grant again before returning.
The query is unavailable to model tools, local RPC and external plugins.
The client checks the selected computer's own built-in manifest for the
method before dispatch. Older owners continue to serve their normal inbox.

An overview returns up to 24 chains and eight workers from the selected
chain. The first surviving task identifies the chain without exposing its
private turn ID. Chat titles and archive flags come from the same owner's
existing headers. Opening a node or edge requests up to 12 explicit task
messages by journal position. The client follows Inf Control revisions
while visible and discards replies from earlier selections or connections.
Each view allows one read at a time. Revisions during that read trigger a
single follow-up, so ongoing deliveries cannot postpone the first result.
Only a worker reply with a host-bound `final_for` becomes a final report.
The response carries the flag without the private turn ID. Neither delivery
status nor a later manual restore changes this flag.

The header index groups deliveries by scope, chain, task, sender and status.
The branch index seeks by worker and position across tasks. The SQLite
regression test compares VM steps and ticket reads with another 8,192
messages on a sibling branch and again on another chain. To include 8,192
distinct chains, measured response sizes and query plans, run
`INF_GRAPH_PROFILE_PLAN=1 cargo test --locked -p inf-codes-runtime --lib graph_cost_of_a_sparse_connection -- --nocapture`.

## Local verification

The desktop watcher includes this plugin's Rust modules and embedded SQL,
schema and instructions. [The local ignore file](.taurignore) leaves UI
edits to Vite. Restart an existing watcher to pick up new watch targets.

From the repository root with the pinned Bun version and an isolated Cargo
target, run the focused runtime tests and optionally exercise the compiled
provider executable with synthetic local CLIs.

```sh
cargo test --locked -p inf-codes-runtime --lib inf_control
cargo test --locked -p inf-codes-runtime --lib worktrees
bun run build:providers
bun run build:providers --check
cargo test --locked -p inf-codes-runtime --lib compiled_inf_control_adapters -- --ignored --nocapture
```

The browser tests use the production pages, a loopback relay, a real
runtime with temporary Git repositories and a synthetic paired phone. Chrome
and a Unix host are required. The tests replace native IPC and provider CLIs.
They do not require a provider account. Set `INF_CONTROL_PREVIEW_DIR` to an
existing directory outside the checkout to save the Russian screenshots.

```sh
bun run --cwd apps/app-frontend build
bun run --cwd apps/app-frontend build:mobile
bun test ./apps/app-frontend/tests/inf-control.browser.ts ./apps/app-frontend/tests/worktrees.browser.ts
bun test ./apps/app-frontend/tests/task-auto-archive.browser.ts
bun test ./apps/app-frontend/tests/agent-graph*.browser.ts
```
