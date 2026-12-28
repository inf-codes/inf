# Automations

This optional built-in runs on the Inf server that owns the source chat.
The React plugin contributes the group page, chat shortcut, proposal card
and settings link. A client can disconnect as soon as the server confirms
a save. A server must be running to execute an instruction.

## Agent contract

The host offers [propose_automation](schema.json) on supported native and
bridge transports. It also supplies [instructions](instructions.md) with
a single fenced reply format to interactive agents, including ACP. If the
prompt includes an automation fence, the text fallback stays inert. A tool
call only prepares a draft. The fallback accepts a complete, validated
assistant reply. The original, successfully completed turn stores the
catalog generation that authorized it. A card resolves against that
turn and its private assistant message on the owning node. User messages,
forked transcripts, partial streams and stale generations cannot confirm
a proposal. The user can edit the plan before saving it.

### Codex sessions

The direct app-server client and the pinned bridge request an always-listed
Inf proposal tool on new interactive threads. Codex persists the initial tool
set on resume. Inf supplies fresh turn instructions, keeps the same session
and accepts the validated fenced fallback if the original tool was absent.
Disabling the plugin or running a scheduled step removes the tool from the
host allowlist, including calls to stale definitions in resumed threads.

Inf disables local Codex scheduling per thread. On supported Apps protocols
it reads the installed snapshot and applies per-tool overrides for the hosted
scheduler's create and update methods. It preserves unrelated tools, explicit
disables and the default Apps policy. A cold snapshot uses a scoped Apps
refresh on Codex 0.158 and paginated server selection starting with 0.159.
Inf checks the thread snapshot again before submitting a prompt. Ambiguous
identifiers, discovery failures or a newly visible scheduler stop submission.
The user can check Codex Apps and send a new request. Inf never writes
Codex configuration or retries a failed or uncertain turn automatically.
Older protocols without supported discovery receive the local feature
override and instructions only. They cannot guarantee hosted tool isolation.

A Codex display hint is an external reference. Inf keeps the original text
available for copying and never imports or executes the referenced task.
The owner records the provider kind on new turns. For older turns the
renderer requires both the standard `codex` ID and a matching Codex entry
in the owner's catalog. An unknown source leaves the reply unchanged.

Lists, open editors and pending proposal reads share the chat renderer's
device group scope. A changed scope retires their state even when the
device, chat and turn IDs and the owner's task revision are unchanged.

The regular runtime tests replay a local app-server trace. On macOS, the
optional transport tests also exercise an installed Codex executable and
the compiled provider. Use absolute paths to a trusted binary and a private
empty fixture directory. The harness creates isolated homes and databases,
uses synthetic identities and restricts child traffic to loopback.

```sh
bun run build:providers
INF_AUTOMATIONS_TEST_CODEX="$(command -v codex)" \
INF_AUTOMATIONS_FIXTURE_DIR="$(mktemp -d)" \
  cargo test --locked -p inf-codes-runtime --lib installed_codex_ -- --ignored --test-threads=1
```

### Plugin handlers

Only the trusted Inf UI calls these handlers, with the destination node
selected separately. Local CLI RPC and sandboxed extensions cannot access
the handlers.

| Method                              | Behavior                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| `proposal`                          | Read a draft by source chat and turn ID.                                                   |
| `preview`                           | Return the owner's clock and the next instant, or a validation error.                      |
| `create`                            | Confirm a proposal once, or create a manual plan using a client-generated request ID.      |
| `list`                              | Read this node's tasks and compact summaries of the five latest runs.                      |
| `history`                           | Retrieve the original instructions and status of each step by task and run ID.             |
| `edit`, `pause`, `resume`, `delete` | Require the current task version. Pause requests cancellation of an active run.            |
| `restart`                           | Review a finished or missed one-time task and explicitly schedule a new run from step one. |

Only a revision counter enters the plugin's replicated snapshot. The page
joins results by node and local ID, labels offline data and refreshes from
each owner on entry or reconnection. While visible, it reads the changed
owner's list on a revision change. Chat text and selection updates do not
trigger reads. Leaving the page suspends subscriptions and retains filters
and an open editor. Disabling the plugin discards that local state.
SQLite keeps a request digest and ID even after deletion so a
stale confirmation cannot resurrect a task. A conflicting request fails.
After an unknown mutation outcome refresh the owner's list before acting.

Each node holds up to 24 tasks, including paused and completed one-time
tasks. They remain available for review or explicit rescheduling until
deleted. Each plan is bounded to 12 KiB of JSON, an 80-character title and
up to eight ordinary prompts. This allows up to 288 KiB of plans, leaving
room for agent metadata and recent run summaries in a single list response.
Deleting a task leaves its chat history intact.

## Timing and recovery

Delays are 1 to 525600 minutes from the owner's commit time. A one-time
local date must be in the future and unambiguous in its IANA time zone.
Cron uses five fields, minute through weekday. Lists, ranges, wildcards,
steps on ranges and wildcards, three-letter month and weekday names and
Sunday 0 or 7 are supported. Restricted month-day and weekday fields
match either day. Missing local minutes are skipped and a folded minute
fires on its first occurrence only.

The owning process holds the normal store lease. A serialized service loop
claims one run per task. It coalesces missed occurrences into one overdue
run and calculates the next occurrence after completion. Disabled, empty
and paused queues wait for a state change without a timer. The catalog
generation invalidates outstanding grants, cards and queued launches on
disable. Offline nodes learn of a change when they reconnect. Re-enabling
keeps tasks, skips elapsed occurrences and pauses missed one-time tasks.

The server resolves the project and agent from the source journal. It
preserves the provider, model and validated inference options. Each step
uses normal provider admission, concurrency limits and history with the
provider's default policy. Explicit elevated permissions, attachments,
selected skills and proposal tools are never copied. Commands go to the
agent as prompts. A native agent still has its own configuration and
credentials. Same-chat runs require the existing provider session.
A fresh chat gets the same project and needs self-contained instructions.

A step's turn ID, provider receipt, prompt and optional new chat commit
together. A claim without a receipt has never submitted a turn. A recorded
receipt is reconciled instead of resubmitted. Only a completed receipt
with unchanged chat context allows a subsequent step. After an interrupted
or missing receipt, a busy or unavailable target, an approval request or
an agent failure, the task pauses for review. Cancelling a process cannot
undo effects it already produced. Exactly-once external side effects
depend on the agent and its tools.

## Verification

Run the following from the repository root with the pinned Bun version
and the locked Rust workspace. Fixtures use synthetic agents and simulated
time. Set `INF_AUTOMATIONS_FIXTURE_DIR` to an isolated test directory to
also exercise closing and reopening a file-backed database. Set
`INF_AUTOMATIONS_PREVIEW_DIR` outside the repository to keep Russian
production UI screenshots from the browser suite.

```sh
cargo test --locked -p inf-codes-runtime --lib automations
bun run --cwd apps/app-frontend build:mobile
bun run --cwd apps/app-frontend build --emptyOutDir=false
bun test ./apps/app-frontend/tests/automations.browser.ts
```
