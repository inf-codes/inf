# Computer Use

[User guide](../../apps/docs/content/docs/computer-use.en.mdx) ·
[Russian guide](../../apps/docs/content/docs/computer-use.mdx) ·
[Attribution](NOTICE.md)

The optional built-in starts with no grants, selected tools or running
driver. It adds a settings page and a `chats.widgets` review card. A computer
owns at most one connection, for one window or one browser document, one
chat and one foreground response. The maximum lifetime is 15 minutes.
Installation and plugin enablement grant no control over a desktop.

## Ownership and consent

- Every action carries the selected node ID and a random runtime scope.
  The handler checks that owner and the device group's current plugin
  revision. Local RPC, the agent CLI and third-party plugins cannot install
  the driver, choose targets, read reviews or authorize calls.
- Node storage lives under `groups/<group>/<node>/computer-use` in the Inf
  data directory. No grant survives a restart. No device sends another node's
  provider command, executable path or window ID.
- Only a user request can enumerate eligible windows. The picker returns
  short-lived opaque handles to the requester. A connection checks the
  selected PID, window ID, owner, title and visibility. Known browser,
  credential, system and terminal surfaces are filtered as a precaution.
  Applications can change their contents and names. Choose a trusted app,
  close sensitive information and review each request.
- A manual send in the chosen chat binds the grant to the actual provider
  and turn. A pending action has a single-use ticket. Approval also needs
  the proof returned with the private review. A denied, withdrawn or stale
  request gets no result from the target.
- Recheck the live provider call, plugin revision, owner, chat, turn, grant,
  tool and target before dispatch and again before result delivery. Pausing
  rejects a pending request and clears control handles. Pausing during an
  action closes the connection. An effect already delivered to the OS cannot
  be undone. Never replay a mutation after an uncertain result.
- Replicated status contains tool names, phases, checks and opaque IDs.
  Pairing codes, titles, site origins, review arguments, images and returned
  labels stay outside the snapshot and Inf's chat journal. Approved results
  go to the chosen provider, whose own retention policy may differ.

## Driver

[The upstream embedding guide](https://github.com/trycua/cua/blob/58fd2cf726de3cfae1cba29e0498a2fd97b2bdd1/libs/cua-driver/rust/Skills/cua-driver/EMBEDDING.md)
describes the host permission model. The MCP client starts the verified
executable directly with `mcp --embedded --direct --legacy-mcp`. It uses
private stdio, Cua's standard policy, a restricted child environment and
disabled telemetry and update checks. Config, cache, state and package paths
for the child stay in the node's private runtime directory. The child retains
only the environment needed for its OS session. X11 sessions that need an
authority file should provide `XAUTHORITY` in that session. No shell, service
registration, PATH change, elevation, OS permission mutation or shared Cua
daemon is needed.
A check uses `initialize`, `tools/list` and a read-only `check_permissions`.
The driver must report the pinned version and expected tools. Inf does
not capture pixels to test access. Review [OS permissions](https://cua.ai/docs/cua-driver/guides/permissions)
on the computer running the chat.

The agent sees a subset of the available driver tools. Window reads request
structured controls without an image. Inf discards values and exposes fresh
control handles. A separate screenshot request returns one size-limited
raster image. Clicks and single-line text entry use only handles from the last read.
Opening a review consumes those handles, including when the user declines.
Inf forwards the original Cua snapshot token and stops on a stale target.
It never looks for a replacement by label or coordinates.
Keys are limited to navigation. Input can be unavailable for an app or
session. Inf does not expose a generic MCP call, desktop capture, raw
coordinates, clipboard, scripts, process management or an input fallback
that escalates privileges.

[driver.json](driver.json) pins release names, exact archive sizes, SHA-256
digests and the allowed file paths and digests for macOS, glibc Linux and
Windows on x86-64 and ARM64. GitHub marks the upstream 0.87.0 tag as a
prerelease. Inf never follows a moving release channel.
Check [Cua's supported macOS minimum](https://github.com/trycua/cua/blob/58fd2cf726de3cfae1cba29e0498a2fd97b2bdd1/libs/cua-driver/README.md)
(14) and the ELF version requirements of both Linux executables (glibc 2.30)
before offering a release. For an update, verify the upstream tag, release
asset metadata and `SHA256SUMS`, then review the archive members, notices
and protocol changes. Recompute file hashes from each verified archive.
Run the offline archive test for all six targets. The downloader accepts
only the official HTTPS asset and one redirect to the release asset host
for that repository. Extraction rejects links and unsafe paths. Only
compiled-in basenames are written, with private modes, to a new directory.
A completion marker is written last. Verification runs before every launch.
Repair creates another copy and preserves existing files.

## Provider routes

| Route                                        | Extra tools                                                      |
| -------------------------------------------- | ---------------------------------------------------------------- |
| Codex app server                             | Direct dynamic tools on a new thread, with live checks on resume |
| Codex bridge                                 | Dynamic tools from the protocol v2 host                          |
| Claude Code bridge                           | SDK MCP tools forwarded to the active Inf turn                   |
| ACP bridge                                   | Local stdio MCP server if supported by the ACP agent             |
| Pi bridge                                    | Pi extension tools routed through its private channel            |
| Direct Claude Code or ACP without the bridge | Unavailable                                                      |

Automatic mode respects `supportsNativeComputerUse` at negotiation. The
current bundled adapters do not advertise this flag and receive the selected
Inf tools when a connection is active. A native
tool remains subject to its provider's permissions. Explicit driver mode
offers the selected tools without that preference. Neither route is a general
provider sandbox. Scheduled work, model discovery and plain-text requests
never receive a Computer Use grant.

Codex restores the catalog created with the thread. The owner remembers
only offered names and an owner/chat/provider/session fingerprint, linked
to the original turn. Unknown or incompatible catalogs require the user's
explicit choice to create an empty chat. No history is reset or resent.
A saved name cannot authorize an action in a later turn.

## Optional browser connection

Preparing the bundled browser extension returns a path relative to the
owning node's data folder and an ephemeral receipt. The local desktop's
**Open folder** action accepts only the owner, runtime scope and receipt.
The main window checks the server lease, plugin generation, directory
identity and exact embedded contents at use time. No path, URL or native
open command is accepted over the network. From a phone or remote computer,
follow the directions to **Settings → Computer Use → Browser tab** on the
owner. Use **Prepare extension** there to revalidate the existing files and
obtain a local receipt even if the Storage plugin is disabled.

The packaged Manifest V3 extension requires Chromium 116 or later. It uses Chrome's
[activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab)
and [scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting)
permissions. It has no persistent site access, debugger or native messaging
registration. A click on the extension and a one-time code connect one
active document to an ephemeral IPv4 loopback listener. The listener checks
the Host, extension Origin and path, then authenticates both peers with
HMAC-SHA-256 and a fresh challenge. No code appears in the address, traffic
or persistent extension storage. The connected badge and
[heartbeat](https://developer.chrome.com/docs/extensions/how-to/web-platform/websockets)
last only for the explicit session.

Only the original top-level document in an isolated world may respond.
The extension rechecks the tab, document, visibility, role, label and element
identity. It offers visible buttons, empty text/search fields and short
scrolls. It cannot evaluate model-supplied JavaScript, choose URLs, enumerate
other tabs, read passwords, inspect cookies or bypass browser prompts.
[Switching tabs or moving the tab to another window](https://developer.chrome.com/docs/extensions/reference/api/tabs#event-onActivated),
navigation and disconnect end the session. Returning to the tab needs a new grant.

## Verification

Run the following from the repository root with the pinned Bun version
and a private Cargo target. Use synthetic folders and a dedicated Chrome
for Testing executable. Do not select a personal browser or profile.

```sh
cargo test --locked -p inf-codes-runtime --lib --test providers computer_use
cargo test --locked -p inf-codes-runtime --lib rpc::tests
cargo test --locked -p inf-codes-runtime --test plugins
cargo test --locked -p inf-codes-providers --test wire
bun test ./plugins/computer-use/model.test.ts ./plugins/providers/bridge/build.test.ts ./apps/app-frontend/tests/extensions.test.ts
bun test ./apps/docs/tests/content.test.ts
bun run --cwd apps/app-frontend build
bun run --cwd apps/app-frontend build:mobile
INF_COMPUTER_USE_TEST_CHROMIUM="$TEST_CHROME" bun test ./apps/app-frontend/tests/computer-use.browser.ts
```

The opt-in tests below use local archives, an official HTTPS download or
a dedicated disposable browser profile. Set `TEST_RELEASES` to an isolated
directory containing the six CLI assets. Set `TEST_BUN` and `TEST_CHROME`
to absolute executable paths. No test starts the real driver, captures
the desktop, changes OS permissions or uses a provider account.

```sh
INF_COMPUTER_USE_TEST_RELEASES="$TEST_RELEASES" cargo test --locked -p inf-codes-runtime --lib verify_release_archives_offline -- --ignored
cargo test --locked -p inf-codes-runtime --lib download_a_release_with_the_production_client -- --ignored
INF_COMPUTER_USE_TEST_CHROMIUM="$TEST_CHROME" INF_COMPUTER_USE_TEST_BUN="$TEST_BUN" cargo test --locked -p inf-codes-runtime --test providers real_unpacked_extension_on_a_synthetic_document -- --ignored
```
