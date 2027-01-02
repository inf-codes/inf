<p align="center">
  <a href="https://inf.codes/en">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="packages/ui/brand/inf-pixel-mark-white.svg">
      <img src="packages/ui/brand/inf-pixel-mark.svg" width="102" alt="Visit the inf.codes website">
    </picture>
  </a>
</p>

<h1 align="center">inf.codes</h1>

<p align="center">
  One app for all your coding agents.<br>
  Use the same chats and terminals on your computers and your phone.
</p>

<p align="center">
  <a href="#downloads">Downloads</a> ·
  <a href="#start-your-first-chat">First chat</a> ·
  <a href="https://docs.inf.codes/en/agents">User guide</a> ·
  <a href="https://docs.inf.codes/en">Plugin SDK</a> ·
  <a href="https://inf.codes/en/privacy">Privacy</a>
</p>

<p align="center">
  <img src="apps/web/app/assets/chat-desktop-en.webp" width="72%" alt="Codex adding a keyboard shortcut for project search on a Mac. The sidebar lists chats from both Mac and Linux.">
  <img src="apps/web/app/assets/terminal-phone-en.webp" width="24.5%" alt="The same chat on a phone with 12 passing tests in the Mac terminal.">
</p>

## Downloads

Install inf.codes on your computer first. You can [pair a phone or tablet](#continue-on-your-phone) later.

| Platform                      | Download                                                 |
| ----------------------------- | -------------------------------------------------------- |
| macOS 13+ · Apple silicon     | [Download DMG](https://inf.codes/download/macos)         |
| Windows · x64                 | [Download EXE](https://inf.codes/download/windows)       |
| Linux · Debian or Ubuntu, x64 | [Download DEB](https://inf.codes/download/linux)         |
| Android · arm64 or x86_64     | [Download APK](https://inf.codes/download/android)       |
| iPhone and iPad               | [TestFlight](https://testflight.apple.com/join/Cdt2XC8z) |

Open **Settings → General** to see the version of the device in your hands.
Signed desktop releases check for updates at startup and every six hours.
After a verified download, save your work before confirming the restart.
Release APKs can download updates on unmetered connections. Android asks
you to confirm installation. On iOS, use TestFlight or the App Store.

Devices using the same computer share [interface preferences](packages/ui-runtime/README.md#shared-preferences).
Changing the theme, sidebar or voice input on your phone updates the open desktop app.
When you start a speech model download, open **Settings → Voice input** on either
device to follow its progress. The model stays on the computer running the chat.

[All releases and signatures](https://github.com/inf-codes/inf/releases) ·
[How to update](https://docs.inf.codes/en/settings#desktop-updates)

<a name="запуск"></a>

<details>
<summary>Build from source</summary>

Install the Bun version in [package.json](package.json), stable Rust, CMake 3.16 or later,
a C++17 compiler and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).
Build the desktop executable and its plugin catalog from the repository root.

```sh
bun install --frozen-lockfile
bun run build
```

For a local installer, follow that build with `bun run --cwd apps/desktop build`.
Local builds without the release verification key show the installed version only.
Use `bun run build:core` to build the headless server and relay. See the
[mobile build instructions](apps/mobile/README.md) for Expo, Xcode and Android.

Run `bun run check` and `bun run test` before committing. Build the website
separately with `bun run build:web`. Run `bun run test:docs` and
`bun run build:docs` for the [bilingual plugin documentation](apps/docs/README.md).

Import interface icons by name from `@inf.codes/ui/components/icons`. Both layers
inherit `currentColor` so selection, status and disabled colors come from the control.
Keep the accessible name on the button, or label a standalone status icon directly.
To add an icon, import its individual `@iconify-icons/ph/<name>-duotone` module in
`packages/ui/src/components/icons.tsx` and follow the existing pure `duotone` exports.
Run `bun test ./packages/ui` to check the SVG layers. Keep brand marks separate.
The app documents include the [Phosphor MIT notice](packages/ui/src/lib/icon-license.ts).
The website serves the Phosphor and Radix notices at `/icon-licenses.txt`.

See the [release workflow](.github/workflows/ci.yml).

### CI and release checks

GitHub Actions runs checks and packaging on [Avrea runners](https://docs.avrea.com/runners/).
Pull requests run the affected checks. Use **CI and builds → Run workflow → checks**
to run the complete suite before tagging. Only stable `vX.Y.Z` tags publish installers
and send the iOS build to TestFlight. The macOS check probes Avrea for iOS SDK
27.2, which provides the iPhone Duo layout guide. If it is unavailable, the
unsigned iOS app builds on GitHub's `xcode-27` image. Export, signing and upload
stay on Avrea.

[Relay](.github/workflows/relay.yml) and [Sites](.github/workflows/sites.yml)
have independent builds, triggers and production deployments. To release one
service manually, open its workflow in Actions, select **Run workflow** and
choose `main`. After verification, the self-hosted runner uses rootless
Docker Compose to build the selected revision, update its services and
wait for health checks. See [Relay](deployment/relay/README.md) and
[Sites](deployment/sites/README.md) for setup and rollback.

The Windows updater tests run in parallel with desktop packaging. The installer
jobs check for the executable and plugin catalog. The release job verifies
the versioned signatures before generating `latest.json` for desktop and Android.

Avrea supplies the Bun and Cargo package proxies, [Turbo remote cache](https://docs.avrea.com/cache/build-cache/turborepo/),
[Xcode compilation cache](https://docs.avrea.com/cache/build-cache/xcode/) and
[Gradle backend](https://docs.avrea.com/cache/build-cache/gradle/). CI enables Gradle
caching and uses [sccache](https://docs.avrea.com/cache/build-cache/sccache/) with
the runner's WebDAV endpoint. Keep Cargo settings in mobile Turbo tasks in sync
with tagged builds. Even `CARGO_TERM_COLOR` affects the [Rust cache key](https://github.com/mozilla/sccache/blob/v0.18.0/src/compiler/rust.rs).
Inspect the post-job statistics for compiler hits.
Container checks use [separate BuildKit caches](https://docs.avrea.com/cache/build-cache/docker/)
for the relay, website and documentation.

The macOS build job sends the ad hoc signed bundle through GitHub Actions
artifacts with one-day retention. A fresh GitHub-hosted `macos-26` runner
signs the app and DMG, retrieves both notarization tickets and verifies them.
The signing runner checks the build job's SHA-256 before importing keys.
The iOS transfer and all downloadable packages stay on GitHub. Signing runs
in fresh jobs with no compiler cache steps. No extra tokens or cache settings
are needed locally.

On a Mac with Xcode, run `bash apps/mobile/tests/ios-entitlements.sh` to check
the TestFlight entitlements without signing credentials.

Run `bun test ./.github`, `python3 -B .github/service_inputs_test.py` and
`actionlint -config-file .github/actionlint.yaml .github/workflows/*.yml` after
editing the workflows. To reproduce the browser suite, run `bun run test:views`
with Chrome installed.

</details>

## Start your first chat

The desktop app includes Codex, Claude Code, [Antigravity](plugins/provider-antigravity),
[Microsoft Freehand](plugins/provider-freehand) and a generic
[Agent Client Protocol (ACP)](https://agentclientprotocol.com/get-started/agents)
adapter. Each runs on the computer that owns the workspace.

1. Install your agent's command-line tool on the computer with your project. Sign in if required.
2. Open inf.codes. On macOS and Linux, Core detects standard installations of Codex, Claude Code, Antigravity and Freehand. If you install one with inf.codes open, return to its window. When a single agent is eligible as a default and you have no saved preference, the composer selects it for new chats.
3. Select **New chat** and choose your computer below the message box. Select the folder icon, choose **Add project** and pick your project folder.
4. Choose a model, review any permission options your agent offers and ask a question about your code.

   > Where does this project handle keyboard shortcuts? Show me how to add one for project search.

To work on a separate branch, select an existing Git project under the new
chat composer, then choose **New worktree**. Review the computer, sibling
folder and `inf/<name>` branch before creating it. The branch starts at the
registered project's HEAD. Personal chats have no worktree action.

For Antigravity, run `agy login` on the computer that hosts your workspace.
Choose Antigravity in the model picker. Its limits appear in the sidebar's **Limits** panel.

For Freehand, run `freehand login` on the computer with your project.
Choose Freehand and a model in the same model picker. Confirm full access
separately in each trusted chat. **Freehand runs shell commands with your
account's permissions without asking again.** Click **Full access** to
return to your previous provider and model.

Use **Settings → Providers** to choose a default, disable an agent or check
the connection. Use **Configure** for a custom path, a replacement executable
or a generic ACP agent. Detection preserves manual paths and explicit disconnects.
An available CLI may still require sign-in.

Your [chat list](https://docs.inf.codes/en/chats) shows conversations from all connected computers.
Each computer keeps its own files and chat history. The agent runs on the computer you choose
and sends the context it needs to your provider.

The **Active** list shows the Git branch and, for linked worktrees, the
checkout folder. Hover over the folder or open the chat menu for its full path.
**Needs you** marks a question or approval request. A question mark on a
collapsed chat's counter means a child needs attention. Use **Sort chats →
Needs you first** to bring those conversations to the top. The project menu
also offers grouping by project or date.

Choose **New subchat** in a chat's row menu or open **Subchats** beside the
title. A subchat starts with an empty history and a separate draft in the same
workspace. It uses the parent's saved provider and model. Creating it sends
no message. Use the up arrow to return, or choose **Parent** in **Subchats**
on a narrow screen. Archiving or deleting a parent leaves its subchats available.

The Codex permission menu remembers your choice on this client for all chats
on the selected computer, including new chats and subchats. **Full access**
requires confirmation and stays enabled after a restart. Choose **Read only**
in the same menu to turn it off for future messages.

After a successful turn, Inf can keep the local Codex App Server and its MCP
connections open. Only the same chat with matching access and settings can
reuse them. Changing reasoning effort or Fast mode keeps the connection.
Each authorized turn gets its own 48-hour limit, regardless of
time spent on previous turns or between messages. Inf retains at most four
idle processes per profile until the last turn's deadline. Archiving the
chat, disconnecting Codex or disabling the provider closes idle connections.
The chat history survives.

Codex manages automatic compaction using the active model's context window and
your CLI settings. To request a summary sooner, send `/compact` on its own in
an existing Codex chat. This uses a model request and keeps the original chat
history in Inf. The context meter shows the latest usage reported by the
agent. It can decrease after compaction.

Antigravity and other ACP agents can resume a saved session if their CLI
supports it. Send `/compact` only if the agent offers that command.
Claude Code runs one isolated request per message. Inf puts stable tool
instructions first for prompt caching. When a reply takes a long time,
use **Stop** to interrupt it. Inf disables Claude Code's stream watchdogs
for this process only. Your CLI settings stay unchanged.

To take notes without sending a request to an agent, choose **No assistant** in the [model menu](https://docs.inf.codes/en/agents).

### Choose project files and agent skills

Type `@` and part of a filename or relative path, such as `@src/header`.
Check the folder for duplicate names. Type `$` to find an installed skill by
name or description. Tap a result or use the arrow keys and **Enter** or
**Tab**. Press **Esc** to close the list. Before sending, remove a file with
its **×** button or delete the selected `$name` from the message.

- Type `$` or `/` to find skills from enabled Inf plugins on the chosen computer.
  For example, enter `$inf.inf-control:delegate` followed by a task. You can
  mention up to eight plugin skills per message. Removing a mention before
  sending removes that skill from the request.
- Codex also lists native skills. ACP agents, including Antigravity, can
  advertise their own slash commands.

<details>
<summary>How the composer queries the owning computer</summary>

The [composer](plugins/composer) uses the [Files plugin](plugins/files) to
list and read project files. Review attachments before sending them.

The computer advertises skill names and descriptions to paired clients.
Core resolves each explicit `$plugin.id:skill-name` mention and supplies the
instructions and optional method to the provider for that turn. A provider
may retain instructions in its own session history. See the
[plugin author guide](packages/plugin-sdk/README.md#ship-a-skill-with-a-plugin)
for an example that calls a plugin method.

</details>

<details>
<summary>Use a text-only provider in a built-in plugin</summary>

The [text worker](plugins/providers/engine/src/text.rs) accepts one short request
from the owning computer. It does not open a thread, start an agent, attach tools
or inherit the workspace. It requires the packaged provider module. Custom CLI
entries and ACP agents do not qualify.

Register `models` with `Runtime::register_text_models(host, plugin_id)` and
request it only when the user asks for models. The payload is `{ provider }`.
The result contains `{ id, name }` rows or `{ error: "auth_required" }`.
Codex uses its local model cache and sign-in. Claude (API) uses the Anthropic
model list and an explicit `ANTHROPIC_API_KEY` in the node's Claude Code
environment. A Claude Code subscription alone does not grant API access.
The Codex text worker lists visible text models that support `none`, `minimal`
or `low` reasoning effort for the active connection. It checks the same list
again before sending a request. The chat model picker has a separate catalog.

Require `state.text_catalog.offered(id, model) == Some(true)` when saving a new
selection. A missing catalog after restart is distinct from a missing model.
Check the plugin installation, the connection revision from
`state.text_connection(id)` and the user's selection before and after each
request. Acquire a permit from `Runtime::text_slots` without waiting and call
`Engine::text_worker(id)` outside storage transactions. Its `complete` method
takes a model ID, fixed host instructions (up to 8 KiB), up to 120,000
Unicode characters of text and an output limit of 1 to 256 characters.
This context profile times out after 25 seconds. For short labels, call
`brief(model, instructions, text)` instead. It enforces 512 bytes of instructions,
400 input characters, a 64-character reply and a 12-second timeout. The worker
reads at most 1 MiB of JSON from stdin. A model's token window may be smaller.
Keep both methods private to the feature. Never expose a general completion RPC
or retry a request with another model.

</details>

<details>
<summary>Add another ACP agent</summary>

On the computer that will run the agent, open a terminal in the root of this repository.
Use the Bun version in [package.json](package.json) and run `bun install --frozen-lockfile` once.

1. Run `bun run cli acp registry` and find an agent marked `available`.
2. Replace `AGENT_ID` in `bun run cli acp add AGENT_ID` with the agent's ID. The command stops so you can review what it will run.
3. If you trust the agent, repeat the command with `--yes` to add it. Agents that launch with `uvx` need it installed on this computer.
4. Open **Settings → Providers**, select **Check installed CLIs** and enable the agent.

If the registry says `manual install`, install the agent on that computer.
In `providers.json` under `INF_CODES_HOME` (default `~/.inf.codes`), add a
[provider](plugins/providers/engine/src/catalog.rs) to the `providers` array.
Give it a unique `id`, a `name`, `"kind": "acp"`, the executable as `command`
and its arguments as an `args` array. Restart inf.codes to load the change.

</details>

## Continue on your phone

Leave inf.codes running on your computer and keep it online.

1. On the owner computer, choose **Settings → Devices → Connect phone**. This creates a network on `wss://relay.inf.codes/v1` on first use. Existing networks keep their relay.
2. Open the [mobile app](apps/mobile/README.md), tap **Scan QR code**, scan the computer screen, then tap **Connect**. You can also choose an image or enter the invitation manually.
3. Compare all seven emoji in order on both screens. Expand **Full fingerprint** for the complete value. If they match, select **The emoji match** and **Approve pairing** on the computer. Choose an online computer to open its chats.

**Keep the QR code private.** It expires in two minutes. A paired phone can read chats and run commands on the computers in the network. To revoke access, choose **Revoke** next to the phone in **Devices** and confirm. Pair again after upgrading from the previous relay protocol.

To pair again after revocation, open **Devices → Connect computer** on the phone and scan a fresh invitation. The button remains available when all computers are offline.

## What to try next

- [Follow a test run](https://docs.inf.codes/en/terminal). Start your tests in **Terminal** below the chat.
  On your phone, select the same computer and terminal tab to see the results.
- [Preview a local site](https://docs.inf.codes/en/browser). Update both apps, then tap the globe on a
  paired phone, select the computer running the site, enter `3000` or `localhost:3000/orders?x=1#item`
  and tap **Go**. A separate session opens immediately. **Send to phone** still works from the computer.
- [Dictate a message](https://docs.inf.codes/en/settings#voice-input). Choose a local speech model or Codex
  in **Settings → Voice input**, then tap the microphone in chat.
- [Get notified](plugins/push-notifications/README.md). Open **Settings → Push Notifications**
  on your phone, select the computer running the agent and allow notifications. Use the bell
  in a chat to choose which events to receive.
- [Manage plugins](packages/plugin-sdk/README.md#release-a-server-and-ui-together). Install,
  update or disable plugins on the selected computer from desktop or mobile.
- [Delegate work to other chats](plugins/inf-control/README.md). Ask
  the current agent to split a task and collect replies. Use separate
  [Git worktrees](https://docs.inf.codes/en/worktrees) for parallel changes.
  By default, chats on the same computer can exchange unlimited messages
  for one hour per request. Each delivery runs a model and may cost money.
  Set a cap or turn messaging off in **Settings → Inf Control**.
  To see assignments and replies as a graph, enable [Agent Graph](plugins/agent-graph/README.md)
  in **Plugins**. It is off by default.
- [Schedule a follow-up](https://docs.inf.codes/en/plugins#schedule-an-agent-task). Ask the
  agent to check a build in an hour, then confirm the proposed time and chat.
  Or open **Automations → Scheduled → Create task**. Choose a chat with a
  successful agent turn, enter up to eight steps, and choose a delay, a local
  date or a recurring schedule. The selected computer runs steps in order
  with read-only access. Keep Inf running there. Use **Automations → Jobs**
  to review background activity or transfer an existing queued job between computers.
  Select **Ask in chat** to return to the conversation and describe a new task.
  The agent proposes the schedule for you to confirm.
- To start a branch, select a Git project under the new-chat composer and choose
  **New worktree**. Chats in linked worktrees show a branch marker in the list.
- **Settings → Secrets** stores named key-value sets shared by plugins with
  the matching permission. To share a revision over the relay, allow its source
  on the receiving computer, then send it from the computer that stores it.

<details>
<summary>Explore optional plugins</summary>

- Review diffs, compare branches and quote changed lines with [Git](plugins/git/README.md).
  Connect [GitHub](plugins/github/README.md) to work with issues and pull requests.
- Use [Memory](plugins/memory/README.md) to keep project and personal notes across chats.
  [Ask User Question](plugins/ask-user-question/README.md) adds forms for agents without native questions.
  [Inline Vis](plugins/inline-vis/README.md) displays static HTML and Markdown previews.
- Connect a local [MCP client](plugins/mcp/README.md) to a running profile.
- Sign in with ChatGPT in **Settings → [Dots](plugins/dots/README.md)** for
  a floating chat and voice calls. **Manage Inf** lets your Dot create chats
  and delegate tasks to agents on that computer.
- Set a [Concurrency Limit](plugins/concurrency-limit/README.md) for each computer.
  To pair devices on the same private network, enable [Local Network](plugins/local-network/README.md).
- Open **Settings → [Slot Inspector](plugins/slot-overlay/README.md)** to find extension points,
  search by plugin ID or highlight empty slots with **Cmd/Ctrl + Shift + L**.

</details>

<details>
<summary>How the phone preview works and how to measure it</summary>

A trusted activation in the bundled mobile workspace can open a loopback site
on the selected computer. A chat link or a bare `localhost:port` address in
prose displays and targets the chat owner. A dedicated native request checks
the live phone view and starts a tunnel on the existing
authenticated link. There is no general plugin action for this operation.
The owner derives the phone ID from that link and checks its own node ID,
device group, Browser installation and current single-use offer before accepting
the exact HTTP or HTTPS origin. A fresh tap can replace that phone's own grant.
A different phone's grant is protected. The computer stores only the origin
for a direct session. The path and query go to the site in the HTTP request,
and the fragment stays in the WebView.

The native phone shell opens a separate WebView with no workspace bridge.
A one-use header sets a private HttpOnly cookie on a temporary loopback
listener. The site sees neither credential. The phone uses a fresh host on
Android and a non-persistent website data store on iOS.

The endpoints multiplex HTTP and upgraded WebSockets over an HTTP/2 stream
inside the existing authenticated, encrypted Inf Relay link. The computer
pins the destination, maps same-origin redirects and streams responses.
Uploads are checked before forwarding and limited to 4 MiB. Closing the direct
tunnel ends that session. A new user action is required after a disconnect.
An explicit **Send to phone** grant can reconnect with the same grant on a
fresh snapshot. Neither flow replays pending requests. Only an updated desktop
runtime or server advertises the offer. An older client can still use the
desktop flow when both devices support phone previews. Updating the relay is
unnecessary.

With the pinned Bun, Cargo and Chrome installed, run from the repository root.
The benchmark uses synthetic devices and a generated loopback site. The three
arguments set round-trip delay in milliseconds, bytes per second per direction
and interaction count.

```sh
bun install --frozen-lockfile
bun run --cwd apps/app-frontend build
bun run --cwd apps/app-frontend build:mobile
cargo build --locked -p inf-codes-runtime --example browser_stream
bun apps/app-frontend/tests/browser-stream.bench.ts 120 1200000 8
```

The harness runs production UI bundles in Chrome and substitutes stdio for
the native bridge. It uses the real Rust phone proxy, relay, runtime and a
pipelined loopback traffic shaper. It reports animation callbacks, touch to
DOM change at the next animation frame, separate HTTP and WebSocket latencies,
concurrent traffic and recovery. It tests a direct open from a new chat, a fresh
open after a disconnect and the desktop sharing flow. These timings do not measure display scanout.
Set `BROWSER_SHOTS` to an existing directory outside the checkout for screenshots.

</details>

<details>
<summary>Set up a device group and use the CLI</summary>

Open **Settings → Inf Devices** on the computer that will approve new devices.
The first invitation creates a private network automatically. To use a
[private relay](deployment/relay/README.md), select **Create network** first
and set **Relay URL** to `wss://your-host/v1`. Loopback addresses only work
for processes on the same host.

- **Connect phone** shows a one-time QR code. Scan it in Inf on the phone.
  Phones can switch between online computers and control their sessions.
- **Add computer or server → Inf app** generates a code for another computer.
  On that computer, open **Inf Devices → Join network** and paste the code.
  If it already belongs to a network, create a separate local profile in
  the dialog. Inf opens a new window with its own Core, chats and projects.
- **Add computer or server → Server CLI** generates a code for a headless
  computer. On the server, set `INF_PROFILE` to the running Core's profile
  directory and run `bun apps/cli/index.ts devices join` from the repository.
  Paste the code at the hidden prompt. For a fresh Unix server, run
  `bun run build:core` first and keep
  `target/debug/inf-core --profile "$INF_PROFILE" --plugins apps/desktop/dist/plugins.json --listen`
  running in another terminal.
- For an isolated headless fixture on one host, see the
  [offline provisioning instructions](apps/relay/README.md#local-use).

Compare all seven emoji in order before approving each device on the owner.
On the owner, use **⋯ → Rename** to change its display name across the network.
The device ID used by the CLI stays the same. **⋯ → Revoke access** removes a
peer. Reconnecting requires a new invitation.

Open **Plugins** and select a card to see the plugin details. Choose
**Source code** to open its repository. To [list your plugin](plugins-marketplace/README.md),
submit its ID and GitHub URL in an issue or a pull request. The directory
contains links only. Plugins displays the metadata from each installed manifest
and reads community listings from the repository's root `plugin.json`.
Adding a link does not install code.

[Official plugin updates](packages/ui-runtime/README.md#publish-official-plugins)
are signed separately from the app. **Plugins → Check for updates** checks
the selected computer. Compatible plugins update without restarting Inf.
Busy plugins finish their work before their server and interface switch
together. A lock marks required plugins. Other switches retain their setting
across updates. A phone receives signed interfaces from its computer. If a
plugin needs a newer Inf, its card shows which device to update.

On the local desktop, open **Plugins → Install from folder** and choose a
community plugin folder. Try [Quick notes](examples/notes/) with Bun installed.
Review its permissions and choose **Install isolated**. Your own pages and
slots work without a publisher key or an edit to the bundled distribution.
For a computer without Bun, share a [prebuilt folder](packages/plugin-sdk/README.md#install-from-a-local-folder).
Publisher-signed releases still use the separate trusted installation path.

With Core running, point the CLI at the local profile. Replace `laptop`
with a paired computer's device ID.

```sh
bun apps/cli/index.ts --profile "$INF_PROFILE" devices
bun apps/cli/index.ts --profile "$INF_PROFILE" plugin list
bun apps/cli/index.ts --profile "$INF_PROFILE" --node laptop plugin list
```

[Plugin SDK](packages/plugin-sdk) · [Automations](plugins/automation) ·
[Inf Control](plugins/inf-control) · [Worktrees](plugins/projects) ·
[Secrets](packages/plugin-sdk/README.md#native-operations-and-secrets) ·
[Dictation](plugins/voice) · [Providers](plugins/providers)

Desktop and mobile publish immutable network snapshots to one store per bridge.
The host reuses unchanged JSON branches and indexes the latest revisions by
node. Contributions receive the full snapshot by default. Trusted built-ins
can subscribe to a narrower view in [the UI bindings](plugins/binding.tsx).
Only the visible reply needs each text or thinking delta. Keep status,
permissions and other controls live when adding a binding, and scope chat
subscriptions by both node and chat ID. Drafts and local model selections also
include the owning group so a new group can reuse those IDs safely.
For an explicit refresh, `useNetworkSource()` lets an action capture the
latest owner at request time, even when a filtered binding skipped revisions.
Discard its response after a newer owner snapshot or a change of identity.
For a review or a saved reading position, use the source's `connection(nodeId)`
token. The bridge replaces it on each change of that computer's availability,
even when both changes arrive in one render. Other computers keep their tokens.

Up to six explicit chat reading positions stay in memory per bridge. After a
reconnect or a changed chat version, the client verifies the latest page and
reads around the saved row directly. A gap between those pages has a separate
load button. Reading positions and message text never go to local storage.

The [iPhone configuration](apps/mobile/app.json) opts into
[ProMotion](https://developer.apple.com/documentation/quartzcore/optimizing-iphone-and-ipad-apps-to-support-promotion-displays).
WebView callbacks and the native compositor can run at different rates.
When profiling production builds, measure the visible document's
`requestAnimationFrame` intervals separately from display refresh. Run React
render counters separately from frame timing.

[Storage](plugins/storage) exposes a read-only `storage.usage` query with no
payload. The selected node measures its own group directory. Sum `database`,
`artifacts` and `browser` file sizes once. The optional `tables` breakdown
estimates parts of `database` from SQLite pages. Above 64 MiB or when the
page budget runs out, `payloads` reports logical byte counts for message
text, attachments and generated images separately. Never add either
breakdown to the file total. Partial counts are lower bounds. Only the
local desktop window can open the data folder.

</details>

## License

inf.codes is available under the [MIT License](LICENSE).
