# Concurrency Limit

This optional [combined plugin](../../packages/plugin-sdk/README.md#release-a-server-and-ui-together)
limits parallel agent runs on the selected computer. Its ID is `inf.concurrency-limit`.

## Set a limit

1. Select the computer in Inf on desktop or mobile. Enable **Concurrency Limit** in **Plugins**.
2. Open **Settings → Concurrency Limit**. Enter a whole number from 1 to 10,000 in **Host limit**, or clear the field for **Auto**.
3. Choose **Save limit**. If another device changed the setting, reload the saved limit before editing again.

Auto allows one run per available processor and falls back to one run when capacity is unknown. A fixed limit overrides Auto. For example, with a limit of 2, the third run waits for a slot. Lowering the limit leaves active runs in progress. Each computer stores its own setting, shared by clients connected to that computer.

## Server contract

The [manifest](plugin.json) grants `db.own` for the plugin's SQLite settings and `turns.admit` for Core's admission check. The view can read the selected computer's identity and call two settings methods.

- `overview({})` returns the saved `{limit, overallLimit, revision}`. The defaults are `null`, `null` and `0`.
- `configure({expectedRevision, limit})` updates the host limit atomically. Use `null` for Auto. The server also accepts an optional `overallLimit` for Core's total count. A missing field keeps its saved value. A stale revision yields `revision_conflict`.

Core alone calls `admit({running, overallRunning, availableParallelism, nodeId})`. The plugin returns `{allow, limit, overallLimit}` with the effective host limit. Both counts must be below their respective caps. A null overall cap means unlimited. The check reads settings without writing. Core owns the counts, queue and retries.

Core currently counts runs within one node, including runs waiting for input. There is no network-wide count or shared cap. The settings page therefore exposes only the host limit.

## Verify

Run `bun test ./plugins/concurrency-limit/tests` and `bun run --cwd plugins/concurrency-limit typecheck` from the repository root. Tests exercise the server dispatcher with an in-memory SQLite database, settings registration and form rendering. They use no live provider.

Adapted from [bb's Concurrency Limit](https://github.com/get-bb/bb/tree/ac5d625/plugins/concurrency-limit).
