# Server plugin SDK

Create a directory under `plugins/`. Put this manifest in `plugin.json`.

```json
{
  "id": "example.titles",
  "version": "0.1.0",
  "name": "Chat titles",
  "description": "List the titles of chats in a workspace.",
  "author": "Example",
  "category": "Chats",
  "icon": "ph:chats",
  "usage": "Call titles with a workspace ID.",
  "entries": { "server": "server.ts" },
  "permissions": ["chats.read"],
  "methods": ["titles"]
}
```

The [marketplace listing](../../plugins-marketplace/README.md#write-the-listing) uses the same manifest. Optional fields include `keywords`, `readme` and `screenshots`. Core includes the declared metadata in `plugins.list` and `state.snapshot`.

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

Run `bun run build:plugins` at the repository root to assemble the local server catalog. Core loads the catalog when it opens a profile. For an isolated build of one package, use `bun --no-macros packages/plugin-sdk/build.ts plugins/example`. This writes `dist/server.js`, `dist/plugin.json` and any declared bundled executables. The builder accepts the public SDK and relative `.ts` or `.js` modules with explicit extensions inside the plugin directory.

## Release a server and UI together

Keep both entry points in one directory. [Inf Control](../../plugins/inf-control/) is a working bundled example. For a third-party plugin, extend the example above with a view, a stylesheet and an explicit UI permission list.

```json
{
  "id": "example.titles",
  "version": "1.0.0",
  "name": "Chat titles",
  "entries": { "server": "server.ts", "view": "ui.tsx", "style": "style.css" },
  "methods": ["titles"],
  "permissions": ["chats.read"],
  "viewPermissions": ["rpc:example.titles/titles"],
  "requires": { "uiApi": "^1.0.0", "slots": ["workbench.tools/v1"] }
}
```

In `ui.tsx`, use [defineView and a slot](../ui-runtime/README.md#contributing-to-a-slot). The React component can call `useCore().plugin("example.titles", "titles", { workspaceId })` through the selected node. Put `@tailwind utilities;` in `style.css` to build scoped utilities. Keep migrations in `migrations.ts` beside `server.ts`. JavaScript entries work too.

Core enforces `permissions` on server calls. The client displays `viewPermissions` separately. Trusted JavaScript shares the WebView, React host and snapshot. Its list describes expected use and provides no JS sandbox. Inspect both entry points and their dependencies before signing. Installation accepts the full set of permissions.

### Install from a local folder

On the desktop where the plugin should run, select **This computer → Plugins → Install from folder**. Choose [Quick notes](../../examples/notes/) or your own folder containing `plugin.json` and a UI entry. Review the ID, version, slots and permissions in the system dialog. **Install isolated** installs this version on the selected computer. Paired clients with a compatible runtime can display its interface. Server methods and private data stay on that computer.

Source folders require Bun. The app includes the compiler and SDK sources. You can install from any directory without a checkout, package installation, publisher key or change to `distribution.json`. The app imports a snapshot of the folder. To update it, increase the stable `major.minor.patch` version and select the folder again. Use the plugin card to disable, enable or roll back. The ID owns its private data across updates and reinstalls. Only approve replacements from an author you trust.

To share a folder with someone who has no Bun installation, run this from the repository root and send the resulting directory containing `isolated.json`.

```sh
bun run plugin:folder examples/notes /path/to/quick-notes
```

Use a unique lowercase dotted ID outside `inf.*`. For a UI-only plugin, omit `entries.server`, `methods` and `viewPermissions`. List the UI grants in `permissions`, even when empty. For a combined plugin, declare `methods`, give the server its own `permissions` and list the UI grants in `viewPermissions`. Each `rpc:<id>/<method>` grant must name this plugin and one of its methods. The isolated server accepts `db.own`, `values.own`, `chats.read`, `messages.read` and `turns.read`. It can write its own data only. Put literal migrations in `migrations.ts` or `migrations.js` as in [the example](../../examples/notes/migrations.ts).

Use static imports of relative TypeScript or JavaScript files inside the folder. The server may also import `@inf.codes/plugin-sdk/server`. See [isolated pages and slots](../ui-runtime/README.md#isolated-pages-and-slots) for supported UI imports, state and events. The compiler ignores package scripts and dependency folders. It rejects linked source files. Keep the compiled UI including CSS and metadata within 1 MiB and the server module within 1 MiB.

The same picker accepts a directory containing a single publisher-signed release without Bun. Inf verifies the pinned publisher before offering **Install**. This option grants trusted code access to the app window. Signature failures never fall back to isolated installation. Catalog updates still require the publisher signature. Server-only packages use the separate marketplace flow.

### Package and distribute

1. Use the private key matching the publisher pinned in Core and the clients. The default private key stays in the ignored `.inf.codes.local/publisher.pem`. For an independent build set `INF_VIEW_KEY_DIR` to a private absolute path, run `bun run views:keygen` once and use that environment to build Core, the client and releases. Keep a safe backup of the private key. Distribute only the public key in host builds.
2. From the repository root run `bun run plugin:pack plugins/inf-control` or `bun run plugin:pack /absolute/path/to/example`. The output is one `<id>.json` in the publisher's `catalog/` or the absolute directory set by `INF_VIEW_CATALOG`. The signature covers the UI, metadata and digest of the complete compiled server package.
3. Place this file in the target computer's `<profile>/catalog/`, its configured `INF_VIEW_CATALOG`, or the `catalog/` next to `plugins.json`. To stage all bundled releases for Tauri, run `bun run views:publish` before bundling. Ordinary frontend and server builds do not sign code.
4. On desktop or mobile, select the computer, open **Plugins** and check for updates. Use the single card for installation, updates, rollback and enablement. The computer verifies both parts and sends only the signed UI envelope to clients. Bump the single `major.minor.patch` version for each new release, even if only CSS changes.

Use the [public directory](../../plugins-marketplace/README.md) to link one repository per ID. A listing supplies metadata only. Executable packages need a trusted publisher. The separate server-only marketplace feed still uses `<profile>/marketplace/trust.json`.

### Compatibility

Community packages use an ID outside `inf.*` and omit `optional`. Core makes them switchable. Server permissions can include `db.own`, `values.own`, `skills.provide`, chat and turn reads and writes, `messages.read` and explicit RPCs. Native operations, provider registration, permanent tools, secrets and persistent workers are reserved for trusted local packages. Bundled updates must stay within the installed capability set. The combined format carries self-contained JS and CSS. It does not ship native executables.

The previous implementation is available for rollback when the SQLite migrations match. Changing migrations requires a forward fix. Keep migration history append-only. An active RPC or worker may make an update busy. Retry when the operation finishes. An older client needs the combined release runtime once before it can manage these packages.

Run `bun run test:unified` for the isolated signed package tests. They build separate Core binaries with temporary publishers.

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

| Permission                           | SDK calls                                                                         |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| `projects.write`, `workspaces.write` | `projects.create`, `workspaces.attach`                                            |
| `workspaces.create`                  | `workspaces.create` for a new Git worktree                                        |
| `chats.read`, `chats.write`          | `chats.get`, `chats.list` and `chats.create`, `chats.rename`                      |
| `messages.read`                      | `messages.list`                                                                   |
| `turns.read`, `turns.write`          | `turns.get`, `turns.last` and `turns.start`, `turns.cancel`, `turns.respond`      |
| `provider.run`                       | `providers.register`, `turn.delta`, `turn.skills`, `turn.tools`, `turn.callTool`  |
| `skills.provide`                     | Publish a skill and optionally bind it to a declared RPC method                   |
| `context.provide`                    | Supply read-only context for a provider request from a trusted local plugin       |
| `peers.read`                         | List paired computers with `ctx.peers.list()`                                     |
| `peers.call`                         | Call this plugin on a specific paired computer with `ctx.peers.call`              |
| `peers.receive`                      | Register the private `peer.handle` method with `ctx.peers.register`               |
| `turn.ask`                           | Use `turn.ask` or `turn.askForm` in a trusted tool handler                        |
| `db.own`                             | `db.run`, `db.get`, `db.all`, `db.batch`                                          |
| `values.own`                         | `values.get`, `values.set` scoped to the plugin                                   |
| `rpc:inf.projects/chat`              | `rpc.call` for exactly that plugin and method                                     |
| `jobs.run`                           | `jobs.register`, `next`, `list`, `pause`, `run`, `enqueue`, `cancel`              |
| `lan.manage`                         | `lan.status()` and `lan.configure({ enabled })` for the network owner's LAN relay |
| `turns.admit`                        | Decide whether an execution node has room for a new turn                          |
| `turns.schedule`                     | Choose pending turns and decide when to pause or resume a chat's queue            |
| `git.read`                           | `git.branch`, `git.origin`, `git.history`, `git.status` and `git.diff`            |
| `http.request:updates`               | Use the declared HTTPS endpoint named `updates`                                   |
| `http.direct`                        | Allow named HTTPS requests in a direct client RPC                                 |
| `companion.request`                  | Call the plugin's packaged TypeScript handler from a direct RPC or provider turn  |
| `companion.interactive`              | Start, poll or cancel a user-initiated handler from a local direct RPC            |
| `companion.store:bot/token`          | Let the packaged handler replace that exact, revision-pinned vault binding        |
| `secrets.use:bot/token`              | `secrets.status` and declared secret bindings                                     |
| `process.run:agent/session`          | `process.spawn` or `process.run` for one native operation                         |

Each invocation starts a fresh QuickJS subprocess with a 32 MiB JS heap, a 512 KiB stack and a five-second JS execution budget. Normal calls have five seconds of wall time and 256 callbacks. Plugins declaring binaries and workers declaring HTTPS have up to 35 seconds of wall time with up to 16,384 callbacks. Live provider sessions have up to 48 hours plus five seconds for worker shutdown. Their five seconds of JS time and 16,384 callbacks renew every five minutes without accumulating unused capacity. JSON frames must fit in 4 MiB. A host callback can finish after the worker deadline. QuickJS exposes no ambient Bun, Node, filesystem or network API. This process boundary lacks an OS sandbox.

An active provider can opt into `process.spawn({binary, operation, captureImages: true})` for JSON stdio operations. This raises the per-line limit from 4 to 32 MiB and the stream budget from 16 to 128 MiB. For provider streams longer than five minutes, only the stream budget renews every five minutes. The host replaces large (at least 512 KiB) base64 PNG, JPEG and WebP strings with `{imageRef, mime}` before passing each frame to JavaScript. The remaining message must still fit the IPC limit. Submit a reference with `turn.image({name, mime, data: {imageRef}})` before stopping the process. References are single-use, private to that process and evicted oldest first above 32 MiB. Core validates the bytes and limits outputs to 16 images and 24 MiB of base64 combined per turn.

On Core 1.3.2 or later, resumable protocols can use `ctx.process.spawn({ binary, operation, reusable: true })`. After a successful turn with no pending work, `stream.stop(key)` allows Core to retain the process between turns until that turn's deadline. A newly authorized turn has its own time budget. Use a non-secret protocol key of up to 4096 bytes. Only locally bound workspace stdio operations with the full 48-hour provider timeout qualify. Core retains at most four idle processes per profile and verifies the binding and executable on every checkout.

The next `spawn` in the same chat with matching permissions and session options can return `stream.reused` with that key. Validate it before sending input, skip initialization on an already initialized connection and register a fresh cancellation frame. Apply effort and service tier on every turn, including changes back to automatic. Use `stream.read(timeoutMs)` to bound a handshake on a retained stream. A plain `stop()` closes the process.

## Child chats

Use `ctx.chats.create({ workspaceId, parentChatId, title, operationId })` with both `chats.read` and `chats.write` to create an empty chat under an active chat in the same workspace. Omit `parentChatId` for a root chat. The parent link is immutable. Archiving or deleting the parent leaves its children and their histories intact.

Reuse the same `operationId` and original inputs when retrying a request. Changing the parent, workspace or original title for that operation produces `operation_conflict`. Older Core versions reject child creation. Do not retry as a root chat.

## Git comparisons

Use `ctx.git.origin({workspaceId})` to read the first configured fetch URL of the workspace's `origin` remote as a pair such as `{host: "github.com", path: "owner/repo"}`. Core accepts HTTPS, SSH and scp-style remotes, strips credentials, the port and the trailing `.git`, and returns `null` for missing, local or unsupported remotes. Linked worktrees share the same origin. This lookup never contacts the remote. Treat the result as a hint and verify access separately.

Use `ctx.git.history({workspaceId})` to list up to 100 recent commits and 256 local branches. Pass a full `commit` ID from that list or a branch name as `base` to `ctx.git.status` and `ctx.git.diff`. A branch comparison runs from its merge base with HEAD to HEAD. Omit both fields for working tree changes. Set `stats: true` on status to request line counts. A missing count means the file could not be counted. See the [Git plugin](../../plugins/git/README.md) for a review workflow.

## Turn admission and queueing

`turns.start`, `turns.retry` and `turns.queue` can return a turn with status `queued` when the execution node is full. Use `turns.queue` to append another message to a busy chat. The [Conversations policy](../../plugins/conversation/queue.ts) allows 12 pending messages per chat and selects the oldest eligible message across chats. A failed or cancelled turn pauses its own chat's follow-ups until another message succeeds. Other chats can still use the released slot. A turn waiting for input still holds its slot.

Use `turns.get` with the returned ID to track the turn, or `turns.queued` to list pending messages in a chat. Pending messages enter history when started. Calling `turns.cancel` or `turns.dequeue` on a pending message removes it and preserves a cancellation receipt. Repeating the same operation cannot start it again. After restart Core records unstarted messages as `interrupted` in history so they can be retried explicitly with a new operation ID.

Trusted bundled servers can declare `"admission": {"method":"admit"}` with `turns.admit` and list the method in `methods`. Only Core can invoke that method. Each enabled policy receives `{running, overallRunning, availableParallelism, nodeId}` and returns `{allow, limit, overallLimit}` with a boolean decision and integer or null limits. Both counts currently cover a single Core profile on the execution node. No cross-computer limit is enforced. Policies can read their own settings with `db.get`, `db.all` and `values.get`. Changing their saved settings or disabling a policy rechecks pending turns.

One required bundled server can declare `"queuePolicy": {"method":"schedule"}` with `turns.schedule`. List the private method in `methods` and register it with `ctx.rpc.handle`. Use the SDK types `QueuePolicyInput` and `QueuePolicyDecision`. The policy receives metadata only and makes a pure decision. Core enforces admission, prevents concurrent execution in a chat and claims the selected message atomically.

| Event     | Input                                                                                                                                                                | Return                                                                       |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `submit`  | `chatId`, chat counts `pending` and `unpaused`, chat activity `active`, eligible work anywhere on the node `ready`, available `capacity` and caller intent `enqueue` | `{action}` with `start`, `enqueue`, `busy` or `full`                         |
| `select`  | `candidates` lists eligible `{id, chatId}` pairs in insertion order                                                                                                  | `{id}` naming a candidate, or `{id:null}` to wait                            |
| `settled` | `chatId`, `pending`, `unpaused` and the turn's terminal `status`                                                                                                     | `{action}` with `pause`, `resume` or `keep` for that chat's pending messages |

## Ship a skill with a plugin

The [chat search example](../../examples/chat-search/) exports one RPC and binds a skill to it. [Inf Control](../../plugins/inf-control/skills/delegate/SKILL.md) uses a skill to explain an existing native tool. Both patterns work in a server plugin or a combined server and UI release.

1. Add `skills.provide` to server `permissions`. In `plugin.json`, set `"skills": ["skills/find/SKILL.md"]` alongside `entries`. Paths are relative to the source directory. Use regular UTF-8 files inside the plugin.
2. Write a YAML header and a Markdown body. Use the optional `method` field for an ordinary RPC exported in `methods` with a closed object schema under `schemas`. See the [complete manifest](../../examples/chat-search/plugin.json) and [handler](../../examples/chat-search/server.ts).

```markdown
---

name: find
description: Search active chat titles on this computer.
method: find
---

Call the bound tool with the user's search phrase as `query`. List the matches.
```

3. Build the server as usual or use `bun run plugin:pack <directory>` for a combined release. The compiled server manifest contains the skill text. The release signature covers it. No provider home directory or machine-wide skill installation is involved.
4. On the connected computer or phone, type `$` or `/` in the composer, select the skill and add the request. For example, send `$example.chats:find invoice`. The ID before the colon identifies the plugin. Native Codex suggestions remain available alongside plugin skills.

Only the selected computer's enabled plugins contribute skill names and descriptions to the snapshot. Core binds explicit mentions in the new request to the current plugin activation. Queued work and provider replies cannot silently switch to a new version. Disable, replace or restart the plugin to revoke previous bindings. Job turns stay limited to their owner. Avoid secrets in Markdown. Like the request itself, a selected skill is sent to the provider and can remain in its conversation history.

Provider plugins can call `ctx.turn.skills()` and `ctx.turn.tools()` during a live turn. The [shared adapter](src/tools.ts) supplies `skillPrompt` for user-level context. Use the returned tool name when one is present. Core checks arguments and dispatches to the bound method with the plugin's existing permissions. A skill cannot register a private `tool.run`, provider or worker entry as its RPC. A plugin that already owns a provider tool can use instruction-only skills. Omitting `method` adds guidance without creating a callable method.

Use up to eight unique lowercase names per plugin, starting with a letter and containing up to 40 letters, digits or hyphens. Headers allow 512 bytes of description, and each file can have 16 KiB of Markdown within 20 KiB total. A turn accepts up to eight distinct skills, 64 KiB of Markdown and 64 KiB of method schemas combined across the selection.

## Provider tools

For an array of objects, declare an explicit `items` schema with `type: "object"`, `additionalProperties: false`, `properties` and any `required` keys. Core validates up to four levels of nested object arrays. Some providers interpret arrays without an item schema as lists of strings.

A trusted bundled plugin declares a `tool` and the private `tool.run` method. Register the handler with `ctx.tools.register`. A provider discovers tools through `ctx.turn.tools()` and invokes one through `ctx.turn.callTool` during its own turn. Core supplies the caller identity and routes the operation to the tool owner. Public RPC cannot invoke `tool.run`. See [Inf Control](../../plugins/inf-control/README.md) and the [provider adapter](src/tools.ts). Use `ctx.runtime.sessionId()` to scope temporary approvals to the current activation.

Grant `turn.ask` to let a trusted tool call `ctx.turn.askForm({ question, questions })` during its invocation. Core binds the form to the active chat and returns selected values by question ID. The wait ends after 240 seconds or at the provider session deadline, whichever comes first. Cancellation and expiry supply no answer. A tool with this permission has a 305-second worker timeout. Public RPCs and jobs cannot open a form.

Use `"fallbackFor": "questions"` inside `tool` for a questionnaire that supplements providers without native support. Providers with `"nativeQuestions": true` in `provider` cannot discover or call that fallback. Only declare it if interactive questions are available in every mode. Codex handles native questions and keeps the optional tool available for ordinary conversations. The [Ask User Question plugin](../../plugins/ask-user-question/) returns the questions and an `answers` object keyed by prompt. The ACP adapter can continue once in its existing session with the submitted answers.

## Automatic turn context

A trusted server plugin can declare `"context": { "method": "context" }`, include `context` in `methods` and grant `context.provide`. Register the private handler with `ctx.rpc.handle`. Core supplies `{ chatId, workspaceId, projectId, turnId }` for a live request. The handler can read its own storage using `db.get`, `db.all` and `values.get` with the corresponding permissions. It has a two-second worker timeout. Return `{ text: string }` with up to 3,900 Unicode characters. An empty string contributes nothing.

Core passes up to eight valid contributions to the provider as `input.pluginContext`. Disabled and failing hooks are skipped. A job can receive context from its own plugin only. The [shared adapter](src/tools.ts) quotes contributions as untrusted data. A contribution's optional `revision` changes when its text or plugin activation changes. Codex passes the current quotes as untrusted App Server context. A restored ACP session can refer to an unchanged set by revision. Skills stay in the current user request. Core leaves the saved message untouched. The provider may retain previously sent text in its own session, so avoid secrets and sensitive details. See [Memory](../../plugins/memory/) for a project-scoped example.

### Context selected for one turn

Set `"selectedOnly": true` alongside `method` to skip this hook on ordinary requests. A trusted client can prepare a selection through a plugin RPC, then pass `contextRef: { plugin, id }` to `turns.start` or `turns.queue`. Use an opaque ID of 1–128 ASCII letters, digits, hyphens or underscores. The owning plugin must validate the ID, chat, provider, lifetime and any other authorization in its own storage. The private hook receives the ID as `contextRef` and the selected `providerId`. The plugin's own `tool.run` also receives that ID from Core.

Core requires the referenced hook to return a valid contribution at execution time. A missing, disabled or failing selection stops the request. The key stays out of the provider input, public turn and message text. A job or a restricted caller can select only its own context.

## Paired computer calls

Trusted server plugins can exchange JSON objects with the same enabled plugin on an enrolled execution node. Register `peer.handle` in `methods` with `peers.receive`. Core supplies the authenticated sender separately from the request body.

```ts
ctx.peers.register(({ peer, params }) => {
  if (params.action !== "ping")
    throw new PluginError("invalid_params", "Unknown action");
  return { receivedFrom: peer.deviceId };
});

// Use the identity selected by the user from await ctx.peers.list().
const reply = await ctx.peers.call<{ receivedFrom: string }>({
  deviceId,
  fingerprint,
  params: { action: "ping" },
});
```

Listing and calling require their respective grants and a direct client action, a live tool invocation or a job. The receiving handler cannot forward calls to another peer. Its descendant turns run read-only with tools scoped to its plugin. Public RPC, provider requests and phone clients cannot invoke the private handler directly. Validate the payload and bind follow-ups to both sender ID and fingerprint. A device name is only a display label. Calls have no automatic retry. Use stable operation IDs and reconcile an unknown outcome before repeating a side effect.

## Background jobs

Use the trusted local catalog for jobs, providers, secret bindings and native executables. The marketplace limits community packages to a smaller set of permissions.

Declare `"jobs": { "report": { "cron": "0 9 * * 1-5" } }`, grant `jobs.run` and add `worker.report` to `methods`. Five-field cron expressions use UTC. Alternatives include `{ "intervalSeconds": 30 }` and `{}` for manual or one-off jobs. Register a callback in the plugin.

```ts
ctx.jobs.register("report", ({ runId, scheduledAt }) => {
  // Save durable progress through ctx.db or ctx.values.
  return { runId, scheduledAt };
});
```

Use `await ctx.jobs.next({ timezone: "Europe/Berlin", after: Date.now(), cron: "0 9 * * 1-5" })` to calculate the next local occurrence without scheduling a job. Pass either a five-field `cron` or a local `once` date in `YYYY-MM-DDTHH:mm` format. The result is a Unix timestamp in milliseconds strictly after `after`. Cron skips missing minutes during daylight saving changes and uses only the first occurrence of repeated minutes. A one-off date must be unambiguous and in the future.

Only the scheduler can call `worker.*`. Public RPC methods can wrap `ctx.jobs.run({ job: "report" })` or `ctx.jobs.enqueue({ job: "report", dueAt, operationId })`. Times use Unix milliseconds. Reuse an operation ID only with identical input. Params and results each have an 8 KiB limit. `pause` affects future schedule ticks, and `cancel` affects queued work. Core serializes executions per plugin and job, with up to four concurrent jobs per profile. It coalesces missed ticks and marks unfinished claims interrupted after a restart. External side effects require their own idempotency strategy. The [automation plugin](../../plugins/automation/server.ts) records recurring reports in its own SQLite database.

## Worker HTTPS

Declare an exact destination in `http` and grant `http.request:<name>`. Each declaration has a canonical HTTPS URL, a fixed GET or POST method and optionally a single credential binding. Use `authorization: { set, key }` for a bearer token or `pathSecret: { set, key }` for a single `{token}` placeholder in the path. Both require `secrets.use:<set>/<key>`. An endpoint can also specify a fixed `userAgent` or switch the authorization scheme to `"Bot"` via `authorizationScheme`. The CLI's `plugin info` shows the template and binding names. Keep credentials out of templates, plugin code, job parameters and logs.

`await ctx.http.request({ endpoint: "updates", body: { offset } })` returns `{ status, body }` for a successful JSON response. Workers and live provider turns can use named endpoints. A client RPC also needs `http.direct`. Core rejects nested RPCs and skill calls on this path. Only POST accepts a JSON body. The caller cannot supply a URL or headers. Core restricts destinations to public DNS addresses, pins them for the request, and disables proxies, retries and redirects.

Each invocation can make up to eight requests within its deadline. Each request has a ten-second timeout, extended to 90 seconds for providers. Jobs share a 30-second I/O budget. Request and response limits are 64 KiB and 512 KiB respectively.

Core drops response headers, suppresses transport errors containing URLs and rejects JSON that echoes a bound token literally or through JSON escaping. A service can transform and return data, so only bind credentials to a trusted service. The optional [Telegram](../../examples/telegram-bot/README.md) and [Discord](../../examples/discord-bot/README.md) examples show sender filtering and durable polling cursors.

## Packaged TypeScript handlers

Core 1.4.0 supports one-shot and interactive calls to trusted TypeScript code packaged with the host. Use this for a protocol that the fixed HTTPS and CLI APIs cannot express. Declare `companion.request` in the server manifest. Register the handler in the [application helper](../../scripts/voice/companions.ts) under the plugin's manifest ID and build the host. Every plugin uses the same SDK call and permission checks. Installing a plugin, including a signed update, cannot add executable code to the helper.

```ts
import { requestCompanion } from "@inf.codes/plugin-sdk/server";

const binding = { set: "example", key: "account" };
const { revision } = await ctx.secrets.status(binding);
const result = await requestCompanion<{ items: string[] }>({
  input: { op: "list" },
  secret: { ...binding, revision },
});
```

Core supplies the authenticated `plugin`, `method` and `turnId` to the handler along with the input object. Only direct client RPCs and live provider turns can invoke it. Validate the method, operation and any turn ID in the handler. Keep service paths, protocol checks and authentication inside the plugin. Return a single JSON object and suppress private values in both results and errors.

The optional binding requires the exact `secrets.use:example/account` permission. Core verifies the revision and passes `{ set, key, value }` over stdin. An unused binding at revision zero has a null value. A removed binding or a stale revision fails. When the request omits the binding, the handler receives `secret: null`. The plugin worker only sees the result. Core rejects literal echoes of a bound value. The handler is responsible for filtering individual fields of a structured credential.

With both `secrets.use:example/account` and `companion.store:example/account`, a handler can include a private string in the reserved `$secret` field of its final response. Core removes that field, checks the activation and binding revision, and saves the replacement in the vault. The caller gets the new `secretRevision`. A handler must never include that reserved revision field or return any credentials in other fields.

For browser and device confirmation flows, also declare `companion.interactive`. Start with `startCompanion({input, secret})` from a local direct RPC. The packaged handler sees `interactive: true` and receives no previous credential. It sends a single public prompt object through the second handler argument and continues working. The prompt must fit in 8 KiB. The SDK returns `{ id, prompt }`. Use the same plugin activation and RPC method to call `pollCompanion(id)` until it returns `{pending:false, value}`. Call `cancelCompanion(id)` when the user cancels or leaves. An abandoned interaction expires after 15 minutes. A new interaction replaces the previous one for this plugin. Core allows up to four plugins to wait at once.

Each invocation allows up to eight exchanges using the remaining resource deadline, capped at 90 seconds per exchange before any interactive wait. A request including the binding must fit in 96 KiB and the response in 512 KiB. Core chooses the adjacent application executable and the entry point. The caller cannot supply a path, command, environment or handler ID. The executable retains its distribution name `inf-voice` and runs plugin calls separately from transcription.

## Native operations and secrets

Declare binary names and operations in the manifest, with fixed `args`, `mode` (`run` or `stdio`), `cwd` (`private` or the active turn's `workspace`) and an optional `timeoutMs`. Source `installed` uses an existing local executable. Source `bundled` supplies a `targets` map such as `{ "aarch64-apple-darwin": "bin/agent" }`. The builder copies each target and writes its SHA-256 digest.

For a CLI that only accepts model options on startup, Core 1.3.2 supports `turnArgs: true` on a provider's `stdio` operation with `cwd: "workspace"`. It prepends the active turn's validated `--model` and `--effort` flags to the fixed arguments, omitting unset values. The plugin cannot supply arguments in `process.spawn` or reuse this process. Changing this policy requires a new owner binding.

Set `turnArgs: true` on the matching `createAcp` adapter as well. A change to either option starts a new session. The adapter uses `ctx.turn.history()` to quote up to 96,000 bytes of completed text from the same chat and provider. Attachments, forwarded messages and fork context are excluded from this call. Inf supplies fork context separately.

`timeoutMs` defaults to 30,000. Core 1.3.1 accepts 1–172,800,000 ms for a provider's `stdio` operations and 1–300,000 ms otherwise. The deadline is capped by the remaining session time. Outside a provider turn, native operations share 30 seconds. A timeout change requires a matching owner binding or grant.

Installed providers, bundled plugins with discoverable CLIs and executables declaring an installable package can use a local owner binding through `binaries.list`, `binaries.bind` and `binaries.unbind`. The binding pins the executable digest, plugin version and complete set of operations. This permits the selected CLI to use the local user's profile. Review the selected executable and its configuration before binding.

On macOS and Linux, Core can bind enabled, bundled plugins with `autoDiscover: true` on an installed binary. The plugin version and binary declarations must match those compiled into the host. Core checks standard installation paths at startup and on local enable. The desktop Providers view checks again on focus for missing CLIs using the local-only `binaries.discover` operation. Discovery verifies the executable without running it. Downloads cannot opt themselves in. Set `INF_DISABLE_PROVIDER_DISCOVERY=1` to skip automatic binding.

After a bundled plugin upgrade, Core can advance the pinned version only if the standard installation resolves to the same canonical path, SHA-256 digest and complete operation policy. This also applies to a manually selected copy at that exact installation. Core preserves explicit disconnects, bindings without a revision and plugin-specific grants in `trusted-binaries.json`. Generic ACP agents, custom paths, changed executables, changed operations and downgrades require manual configuration.

### Offer a verified native package

Core 1.4.0 lets a trusted plugin add `"install": "release.json"` to a `"source": "installed"` binary. Keep `autoDiscover` off. The builder reads a plugin-local JSON file up to 64 KiB and embeds it in the server manifest. The installed host pins the declaration. New package pins require a host release. See the [Computer Use declaration](../../plugins/computer-use/plugin.json) and [full release descriptor](../../plugins/computer-use/driver-release.json).

- Provide a semantic `version` and a `targets` object with up to 16 Rust target triples. For each target set an HTTPS `url` without credentials, query or fragment, exact `bytes` up to 128 MiB, lowercase `sha256`, `format` (`tar.gz` or `zip`) and optional single top-level `prefix`.
- The installer follows HTTPS redirects on the release host. If a CDN serves the archive, declare up to four additional exact lowercase hostnames in the top-level `redirectHosts` array. Use only DNS names without schemes, ports, paths or wildcards. The worker and view cannot override these hosts.
- Set `executable` to a relative path after stripping the prefix. Map the executable, required helpers and notices to their lowercase SHA-256 digests in `files`. Use portable path components of letters, digits, dot, underscore and hyphen separated by `/`. The host accepts up to 128 files, 4096 archive entries and 256 MiB expanded. Only declared regular files reach the private package directory. The host checks the approved hashes again on reuse.
- Use [local view controls](../ui-runtime/README.md#local-program-setup) for explicit installation, file selection and disconnection. The worker only runs operations already declared and approved. Changing a package binding invalidates the plugin session. A disconnect cannot silently reactivate an older manual grant.
- For graphical clients set `"desktopSession": true` only with `"mode": "stdio"` and `"cwd": "private"`. Linux passes display, authentication file, session bus and desktop identifiers. Windows passes system, profile and temporary directory locations and suppresses a console window. The host clears the ambient environment and sets `DO_NOT_TRACK=1` for desktop helpers that support it. The plugin owns driver-specific protocol, features and permission checks in TypeScript.

### Manual grants

For granular manual grants use `<profile>/trusted-binaries.json`, a private file with mode `0600` on macOS or Linux. Use an array of records matching the compiled manifest. For installed executables `path` is the canonical absolute executable path. For bundled executables it is the absolute distribution folder containing `bin/`. Verify the executable independently and supply its lowercase SHA-256 digest. The following sample matches the [ACP operation](../../plugins/provider-acp/plugin.json) after supplying a real path and digest.

```json
[
  {
    "plugin": "inf.provider-acp",
    "version": "0.1.1",
    "binary": "agent",
    "operation": "session",
    "source": "installed",
    "path": "/absolute/path/to/agent",
    "sha256": "<64 lowercase hexadecimal digits>",
    "policy": {
      "args": [],
      "mode": "stdio",
      "cwd": "workspace",
      "timeoutMs": 172800000
    }
  }
]
```

Native programs run with the node user's OS access. Core clears the environment, restores selected profile and system variables for local owner bindings, and discards stderr. A `run` operation may bind `secretEnv: { SERVICE_TOKEN: { set: "bot", key: "token" } }`. It then receives only an exit status and `stdout: null` in the SDK. Streaming operations accept newline-delimited JSON and cannot bind secrets. Keep prompts in the protocol payload, outside the argument list.

Settings → Secrets and the trusted host use one shared key-value vault per computer. `secrets.set` addresses a value by set and key. Every plugin declaring the matching `secrets.use:<set>/<key>` can bind that same value. `secrets.list` returns metadata only. To copy a revision between paired computers, authorize the source on the receiving computer and send it from the source. The plugin can check configuration and revision with `ctx.secrets.status`. Raw vault access stays in Core. The local vault uses a private key file next to the encrypted database. Protect the entire profile and its backups.

## Agent providers

The [ACP](../../plugins/provider-acp/server.ts), [Antigravity](../../plugins/provider-antigravity/server.ts), [Codex](../../plugins/provider-codex/server.ts) and [Claude Code](../../plugins/provider-claude/server.ts) adapters are tested with synthetic local executables. ACP adapters decline interactive permission requests. Claude Code runs a single prompt with tools and session persistence disabled.

The [ACP adapter](src/acp.ts) is available as `createAcp` from `@inf.codes/plugin-sdk/acp`. It handles session setup and restoration, configuration, streaming, skill instructions, tool activity and cancellation. The plugin registers the returned provider and its own catalog RPC. Each plugin owns its launch policy and session IDs. Antigravity runs `agy acp --stdio` and exposes quota windows from `agy usage --json` through a separate `limits` RPC. The UI receives usage percentages and reset times only for the displayed windows.

The Codex plugin exposes `check`, `preferences` and `configure`. The check starts a separate [App Server](https://developers.openai.com/codex/app-server/) in a private directory, calls `account/read` without forcing token refresh, then calls `model/list`. It returns connection and sign-in state, a known authentication type when available, and visible model choices. It starts no thread or model turn. Read the stored revision before calling `configure` with `{ model, expectedRevision }`. An empty model string removes the explicit override. A model change applies when the next turn starts.

## Working examples

- [Projects](../../plugins/projects/server.ts) composes project creation, workspace attachment and a first chat. These writes are separate operations.
- [Conversation](../../plugins/conversation/server.ts) selects a provider per chat. Reuse an operation ID only when retrying the same input with the same provider.
- [Echo fixture](tests/fixtures/echo/server.js) is a JavaScript adapter compiled only by the test harness. It is absent from both application catalogs.
- [Notes](../../plugins/notes/server.ts) uses SQLite, profile values and RPC. Put schema changes in [migrations.ts](../../plugins/notes/migrations.ts) or `migrations.js` as `export const migrations = [...]`. The builder parses a JSON5 array literal without executing code. Use quoted SQL strings, consecutive versions from 1, and append new migrations to preserve existing checksums.
