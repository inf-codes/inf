<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="packages/ui/brand/inf-pixel-mark-white.svg">
    <img src="packages/ui/brand/inf-pixel-mark.svg" width="102" alt="">
  </picture>
  <br>
  inf.codes
</h1>

<p align="center">
  Run Codex or Claude Code on your computer.<br>
  Use the same chat and terminal on your phone.
</p>

<p align="center">
  <a href="#downloads">Downloads</a> ·
  <a href="#start-your-first-chat">First chat</a> ·
  <a href="https://docs.inf.codes/en">Docs</a> ·
  <a href="https://inf.codes/en">Website</a>
</p>

<p align="center">
  <img src="apps/web/app/assets/chat-desktop-en.webp" width="73.5%" alt="Codex adding a keyboard shortcut for project search on a Mac. The sidebar lists chats from both Mac and Linux.">
  <img src="apps/web/app/assets/terminal-phone-en.webp" width="25%" alt="The same chat on a phone with 12 passing tests in the Mac terminal.">
</p>

## Downloads

You only need the desktop app to get started. Add the mobile app to [connect your phone](#continue-on-your-phone).

| Platform                      | Format     | Status      |
| ----------------------------- | ---------- | ----------- |
| macOS 13+ (Apple silicon)     | DMG        | Coming soon |
| Windows (x64)                 | EXE        | Coming soon |
| Linux (Debian or Ubuntu, x64) | DEB        | Coming soon |
| Android (arm64, x86_64)       | APK        | Coming soon |
| iPhone and iPad               | TestFlight | Coming soon |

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
connection to fetch the agent adapters.

- **iOS** requires Xcode, CocoaPods and the `aarch64-apple-ios` Rust target.
  Set `APPLE_DEVELOPMENT_TEAM` and configure signing in Xcode for `bun run build:ios`.
  For the simulator, use `bun run build:ios:sim` with the matching simulator target.
- **Android** requires a JDK, the Android SDK and NDK, `ANDROID_NDK_HOME` and the
  `aarch64-linux-android` and `x86_64-linux-android` Rust targets.
  Run `bun run build:android` for a test APK.

Before committing, run `bun run check` and `bun run test`. Build the website and help center
separately with `bun run build:web` and `bun run build:docs`.

See the [build and test notes](agents/checks.md#сборки), [architecture](agents/architecture.md)
and [release instructions](agents/updates.md) in Russian.

</details>

## Start your first chat

1. On the computer with your project, install [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) or [Claude Code](https://code.claude.com/docs/en/quickstart) and sign in.
2. In inf.codes, open **Settings → Providers**. Choose your computer, select **Check installed CLIs** and enable your agent.
3. Select **New chat** and choose your computer below the message box. Select the folder icon, choose **Add project** and pick your project folder.
4. Choose a model, review the permissions and ask a question about your code.

   > Where does this project handle keyboard shortcuts? Show me how to add one for project search.

Your [chat list](https://docs.inf.codes/en/chats) shows conversations from all connected computers.
Each computer keeps its own files and chat history. The agent runs on the computer you choose
and sends the context it needs to your provider.

To take notes without sending a request to an agent, choose **No assistant** in the [model menu](https://docs.inf.codes/en/agents).

## Continue on your phone

Leave inf.codes running on your computer and keep it online.

1. On the computer, open **Settings → Inf Devices → Phones** and select **Connect phone**.
2. Open inf.codes on your phone, tap **Scan QR code** and point the camera at the computer screen.
3. Check the computer name and tap **Connect** within a minute. Open **Chats** and select your conversation.

**Keep the QR code private.** A paired phone can read chats and run commands as you.
To disconnect a lost phone, select **Revoke access** next to it in [Inf Devices](https://docs.inf.codes/en/mobile).

## What to try next

- [Follow a test run](https://docs.inf.codes/en/terminal). Start your tests in **Terminal** below the chat.
  On your phone, select the same computer and terminal tab to see the results.
- [Preview a local site](https://docs.inf.codes/en/browser). Open the site in **Browser** and select **Send to phone**.
  On your phone, tap the globe and choose the same computer.
- [Dictate a message](https://docs.inf.codes/en/settings#voice-input). Choose a local speech model or Codex
  in **Settings → Voice input**, then tap the microphone in chat.
- [Manage plugins](https://docs.inf.codes/en/plugins). Turn features such as agent memory and
  interactive previews on or off for all your devices.

<details>
<summary>Set up a device group and use the CLI</summary>

For a group of computers, create a separate configuration for each device.
Run this once in a private checkout. The default relay requires no account or inbound ports.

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

See [device connections](agents/sync.md) to use the public relay or
[host your own relay](deployment/relay/README.md) and pass its WSS URL
ending in `/v1/state` as the first argument to `relay:pair`.

To try the [example plugin](examples/chat-count), open **Plugins → Catalog → Install from folder**
on a computer. Select the folder, review the permissions and choose **Install**.
Only install code you trust. Changes apply to the entire group.

With the local computer running, you can also use the CLI. Omit `--node mac`
and `--target server` for a single computer without a named group.

```sh
bun run cli --node mac --target server node ping
bun run cli --node mac devices list
bun run cli --node mac provider list --all
bun run cli --node mac concurrency-limit status --json
bun run cli --node mac memory catalog
bun run cli --node mac plugins add examples/chat-count
bun run cli --node mac plugins install chat-count
```

[Plugin SDK](agents/plugins.md) · [Concurrency limits](agents/concurrency-limit.md) ·
[Agent memory](agents/memory.md) · [Secrets](agents/secrets.md) ·
[Inline visualizations](agents/inline-vis.md) · [Providers](agents/provider-engine.md)

</details>
