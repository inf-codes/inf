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
  <a href="https://docs.inf.codes/en">User guide</a> ·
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

Starting with 0.1.1, the Android app checks GitHub Releases and downloads
verified APKs on unmetered connections. Android asks you to confirm installation.
If you're on 0.1.0, install the new APK over the existing app once.
The iOS beta opens after Apple approves the first build.

[All releases and signatures](https://github.com/inf-codes/inf/releases) ·
[How to update](https://docs.inf.codes/en/settings#desktop-updates)

<a name="запуск"></a>

<details>
<summary>Build from source</summary>

Install the Bun version in [package.json](package.json), stable Rust, CMake 3.16 or later,
a C++17 compiler and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).
To build a desktop installer, run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run build
```

Use `bun run start` to run the desktop app directly. The first build needs an internet
connection to fetch the agent adapters and the pinned sources for the
[standalone TinyASR filter](plugins/voice/engine/BUILD.md).

Run `bun run build:providers` once to prepare the provider hosts for a manual
build. After that, `cargo build --locked -p inf-codes-desktop` checks the
worker against its current sources and rebuilds stale copies from the cached
hosts offline. Debug builds prefer the workspace worker. Packaged apps use
the worker shipped beside the executable. Run `bun run build:providers --check`
to verify the desktop copies, chat handshakes and private text pipe without
changing files, connecting to a provider or sending a model request.

Desktop and server builds include the filter, its GPL licence and corresponding
source archive. Desktop tasks prepare the filter automatically, including
for local debug builds. `bun run build:tinyasr --test` verifies the sources and
builds the filter for `target/debug` and `target/release` with Rust.
For a manual server build, run it before
`cargo build --locked --release -p inf-codes-server` and keep
`inf-codes-tinyasr` next to the server. Plain Cargo builds also work without
the filter. The remaining speech models do not depend on it. Weights are
downloaded only when someone selects **Download** in Voice input.

- **iOS** requires Xcode, CocoaPods and the `aarch64-apple-ios` Rust target.
  Set `APPLE_DEVELOPMENT_TEAM` and configure signing in Xcode for `bun run build:ios`.
  For the simulator, use `bun run build:ios:sim` with the matching simulator target.
- **Android** requires a JDK, the Android SDK and NDK, `ANDROID_NDK_HOME` and the
  `aarch64-linux-android` and `x86_64-linux-android` Rust targets.
  Run `bun run build:android` for a test APK.

Before committing, run `bun run check` and `bun run test`. Build the website and help center
separately with `bun run build:web` and `bun run build:docs`.

Import interface icons by name from `@inf.codes/ui/components/icons`. Both layers
inherit `currentColor` so selection, status and disabled colors come from the control.
Keep the accessible name on the button, or label a standalone status icon directly.
To add an icon, import its individual `@iconify-icons/ph/<name>-duotone` module in
`packages/ui/src/components/icons.tsx` and follow the existing pure `duotone` exports.
Run `bun test ./packages/ui` to check the SVG layers. Keep brand marks separate.
The app documents include the [Phosphor MIT notice](packages/ui/src/lib/icon-license.ts).
The website serves the Phosphor and Radix notices at `/icon-licenses.txt`.

See the [architecture overview](AGENTS.md#architecture), [checks](AGENTS.md#verification)
and [release workflow](.github/workflows/ci.yml).

### CI and release checks

GitHub Actions runs checks and packaging on [Avrea runners](https://docs.avrea.com/runners/).
Pull requests run the affected checks. Use **CI and builds → Run workflow → checks**
to run the complete suite before tagging. Only stable `vX.Y.Z` tags publish installers
and send the iOS build to TestFlight. The macOS check probes Avrea for iOS SDK
27.2, which provides the iPhone Duo layout guide. If it is unavailable, the
unsigned iOS app builds on GitHub's `xcode-27` image. Export, signing and upload
stay on Avrea. The two production deployment jobs still use local Unix sockets
on the deployment host.

The Windows ConPTY test runs in parallel with desktop packaging. It opens
real shells on a separate Windows runner and must pass before publication.
The installer job still extracts the NSIS package and checks its contents.

Avrea supplies the Bun and Cargo package proxies, [Turbo remote cache](https://docs.avrea.com/cache/build-cache/turborepo/),
[Xcode compilation cache](https://docs.avrea.com/cache/build-cache/xcode/) and
[Gradle backend](https://docs.avrea.com/cache/build-cache/gradle/). CI enables Gradle
caching and uses [sccache](https://docs.avrea.com/cache/build-cache/sccache/) with
the runner's WebDAV endpoint. Keep Cargo settings in mobile Turbo tasks in sync
with tagged builds. Even `CARGO_TERM_COLOR` affects the [Rust cache key](https://github.com/mozilla/sccache/blob/v0.18.0/src/compiler/rust.rs).
Inspect the post-job statistics for compiler hits.
Container checks use [separate BuildKit caches](https://docs.avrea.com/cache/build-cache/docker/)
for the relay, website and documentation.

The macOS build job sends the ad hoc signed bundle to the signing runner
through [Avrea artifacts](https://docs.avrea.com/workflow-artifacts/) with
one-day retention.
The signing runner checks the build job's SHA-256 before importing keys.
The iOS transfer and all downloadable packages stay on GitHub. Signing runs
in fresh jobs with no compiler cache steps. No extra tokens or cache settings
are needed locally.

For TestFlight builds with push enabled, the signing runner checks the embedded
Expo project and gives the unsigned archive an ad hoc signature requesting
production APNs. Xcode carries this capability into the distribution signature.
Both the profile and exported IPA must allow production push. On a Mac with
Xcode, run `bash apps/app-mobile/tests/ios-entitlements.sh` to test this
preparation without signing credentials.

Run `bun test ./.github`, `python3 -B .github/service_inputs_test.py` and
`actionlint -config-file .github/actionlint.yaml .github/workflows/*.yml` after
editing the workflows. To reproduce the browser suite, build the desktop
frontend and mobile document first, then run
`bun run --cwd apps/app-frontend test:mobile --parallel=4` with Chrome installed.

</details>

## Start your first chat

inf.codes can detect OpenCode, Pi, Codex, Claude Code, Grok Build, Hermes Agent,
Antigravity, omp and fx. You can also add other agents that support the
[Agent Client Protocol (ACP)](https://agentclientprotocol.com/get-started/agents).

1. Install your agent's command-line tool on the computer with your project. Sign in if required.
2. In inf.codes, open **Settings → Providers**. Choose your computer, select **Check installed CLIs** and enable your agent.
3. Select **New chat** and choose your computer below the message box. Select the folder icon, choose **Add project** and pick your project folder.
4. Choose a model, review any permission options your agent offers and ask a question about your code.

   > Where does this project handle keyboard shortcuts? Show me how to add one for project search.

Your [chat list](https://docs.inf.codes/en/chats) shows conversations from all connected computers.
Each computer keeps its own files and chat history. The agent runs on the computer you choose
and sends the context it needs to your provider.

To take notes without sending a request to an agent, choose **No assistant** in the [model menu](https://docs.inf.codes/en/agents).

### Choose project files and agent skills

Type `@` and part of a filename or relative path, such as `@src/header`.
Check the folder for duplicate names. Type `$` to find an installed skill by
name or description. Tap a result or use the arrow keys and **Enter** or
**Tab**. Press **Esc** to close the list. Before sending, remove a file with
its **×** button or delete the selected `$name` from the message.

- Codex lists enabled skills for this workspace, including shared and plugin
  skills returned by the App Server. Select up to 16 per message.
- Claude Code and Pi accept one skill per message. The list reads installed
  `SKILL.md` metadata in standard user and project folders. Claude Code uses
  `.claude/skills`. Pi uses `~/.pi/agent/skills`, the project's `.pi/skills`
  and both user and project `.agents/skills`. Local visibility settings apply.
  Bundled-only skills, plugin caches, extra packages and ancestor folders
  are outside this search. Neither CLI starts when you open the list.
- ACP agents and custom protocol hosts have no typed skill catalog.
  Their slash commands can include session controls. Skill availability
  follows the agent and workspace, with no separate per-model list.

<details>
<summary>How the composer queries the owning computer</summary>

The [composer](plugins/chat-composer) calls `projects.search` with a project
or chat ID. It searches up to 20,000 entries at 16 levels and returns up to
50 relative paths. It skips hidden and dependency folders, links and common
credential filenames. Review files before sending. A filename cannot tell
you whether a document contains sensitive information.

Only after selection does `projects.file` return versioned chunks. The existing
attachment path accepts PNG, JPEG, WebP and UTF-8 text, up to 16 files and
1.8 MB per message. Project files must fit the limit before transfer.

`providers.skills` returns up to 512 names and short descriptions. It never
installs or runs a skill. The optional `skills` array on `providers.send` records
each selected name and UTF-16 start offset in the submitted text. The owning
computer resolves the invocation and keeps skill paths and instructions local.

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

1. On the computer, open **Settings → Inf Devices → Phones** and select **Connect phone**.
2. Open inf.codes on your phone, tap **Scan QR code** and point the camera at the computer screen.
3. Check the computer name and tap **Connect** within a minute. Open **Chats** and select your conversation.

**Keep the QR code private.** A paired phone can read chats, run commands as you and access local sites.
To disconnect a lost phone, select **Revoke access** next to it in [Inf Devices](https://docs.inf.codes/en/mobile).

## What to try next

- [Follow a test run](https://docs.inf.codes/en/terminal). Start your tests in **Terminal** below the chat.
  On your phone, select the same computer and terminal tab to see the results.
- [Preview a local site](https://docs.inf.codes/en/browser). Update both apps, then tap the globe on a
  paired phone, select the computer running the site, enter `3000` or `localhost:3000/orders?x=1#item`
  and tap **Go**. A separate session opens immediately. **Send to phone** still works from the computer.
- [Dictate a message](https://docs.inf.codes/en/settings#voice-input). Choose a local speech model or Codex
  in **Settings → Voice input**, then tap the microphone in chat.
- [Get notified](https://docs.inf.codes/en/settings#notifications). Open **Settings → Notifications**
  on your phone, select the computer running the agent and allow notifications. Use the bell
  in a chat to choose which events to receive.
- [Manage plugins](https://docs.inf.codes/en/plugins). Turn features such as agent memory and
  interactive previews on or off for all your devices.
- [Delegate work to other chats](https://docs.inf.codes/en/inf-control). Ask
  the current agent to split a task and collect replies. Use separate
  [Git worktrees](https://docs.inf.codes/en/worktrees) for parallel changes.
  By default, chats on the same computer can exchange unlimited messages
  for one hour per request. Each delivery runs a model and may cost money.
  Set a cap or turn messaging off in **Settings → Inf Control**.
- [Schedule a follow-up](https://docs.inf.codes/en/plugins#schedule-an-agent-task). Ask the
  agent to check a build in an hour, then confirm the proposed time and chat.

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

For a group of computers, create a separate configuration for each device.
Run this once in a private checkout. The [default relay](packages/relay/production-url.txt)
requires no account or inbound ports.

```sh
bun run relay:pair mac server laptop --phone iphone --phone pixel
```

Send each file in `.inf.codes.local/` only to its intended device over a private channel.
The command won't overwrite an existing directory.

- On the Mac, run `INF_CODES_NODE_CONFIG="$PWD/.inf.codes.local/mac.json" bun run start`.
  The installed app also reads `node.local.json` in its configuration directory.
  Use `laptop.json` on the laptop.
- On a computer without a desktop, run `bun run start:server .inf.codes.local/server.json`.
- On a trusted computer, place `iphone.txt` next to `mac.json`. In **Inf Devices → Phones**,
  select **Show QR code** for that phone. Use a separate invitation for each phone.
  Group invitations grant access to every computer in the group. Hiding the code
  or disconnecting the phone leaves the invitation valid until the group keys change.

If you [host your own relay](deployment/relay/README.md), pass its WSS URL ending
in `/v1/state` as the first argument to `relay:pair`.

To try the [example plugin](examples/chat-count), open **Plugins → Catalog → Install from folder**
on a computer. Select the folder, review the permissions and choose **Install**.
Only install code you trust. Changes apply to the entire group.

On desktop, **Plugins → Catalog** groups built-in and third-party plugins by
category. Select a GitHub username to visit the author's repository or open
**Source code** on the plugin page to inspect the listed commit. We don't
audit third-party code. Only install plugins from developers you trust.

To [submit a plugin](plugin-marketplace/README.md#submit-a-community-plugin),
select **Submit a plugin** next to **Install from folder** or open a
metadata-only PR. Keep the source, package and screenshots in your repository.

With the local computer running, you can also use the CLI. Omit `--node mac`
and `--target server` for a single computer without a named group.

```sh
bun run cli --node mac --target server node ping
bun run cli --node mac devices list
bun run cli --node mac provider list --all
bun run cli --node mac concurrency-limit status --json
bun run cli --node mac push-notifications status --json
bun run cli --node mac memory catalog
bun run cli --node mac --target server storage usage
bun run cli --node mac plugins add examples/chat-count
bun run cli --node mac plugins install chat-count
```

[Plugin SDK](packages/app/plugin-sdk) · [Concurrency limits](plugins/concurrency-limit) ·
[Automations](plugins/automations) ·
[Inf Control and Worktrees](plugins/inf-control) ·
[Agent memory](plugins/memory) · [Secrets](plugins/secrets) ·
[Inline visualizations](plugins/inline-vis) · [LaTeX](plugins/latex) · [Providers](plugins/providers)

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

The [iPhone configuration](apps/app-mobile/app.json) opts into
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
