# Computer Use

Use an agent to inspect controls, click a named button or enter one line in a visible app on macOS, Windows or Linux. For example, open Calculator and ask “Use Computer Use to find the Seven button.” Review the app and provider before choosing **Allow app in this chat**.

## Set up the execution computer

1. On the computer that runs your agent, open **Settings → Computer Use** in Inf. Select the local computer if you were working on a peer. Enable the plugin.
2. Click **Install Cua Driver**. Inf chooses the x64 or ARM64 build for macOS, Windows (MSVC) or Linux (glibc), checks the archive and each file against the [pinned release](driver-release.json), then connects the private copy in this profile. [Cua Driver 0.91.1](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.91.1) runs over private stdio with `mcp --direct --legacy-mcp`. Setup leaves your PATH unchanged and avoids a shared daemon. Inf passes [DO_NOT_TRACK=1](https://github.com/trycua/cua/blob/cua-driver-rs-v0.91.1/libs/cua-driver/rust/crates/cua-driver/src/telemetry.rs) for this process to disable Cua telemetry.
3. Review **System access** and click **Check again** after changing permissions. The settings probe initializes the driver, checks the required MCP tools and calls `check_permissions` without prompting, listing windows or capturing the screen.
4. Start a new chat if your provider registers tools only at thread creation.

| Platform | Access                                                                                                                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS    | Open **Accessibility** and **Screen Recording** from Settings. Grant access to the app identified by the direct runtime, normally inf.codes. Restart it if prompted. Leave password fields while Secure Input is active. |
| Windows  | Run Inf in an interactive session with UI Automation and window messaging. Keep `cua-driver-uia.exe` next to `cua-driver.exe` for a custom installation. Windows can prevent interaction with elevated apps.             |
| Linux    | Start Inf from a desktop with AT-SPI and a session bus. Use X11 or a Wayland compositor supported by Cua. XWayland may only see X11 apps. A headless shell is insufficient.                                              |

Already have a compatible driver? Expand **Use an existing driver** or **Driver file**, then choose the file or enter an absolute path. Select `CuaDriver.app` on macOS, `cua-driver.exe` on Windows or `cua-driver` on Linux. **Connect and check** runs the selected executable with your user privileges. Use a copy you trust, including its helpers. On Unix, use an executable owned by you or root under protected directories. Group-writable application folders can be rejected. Use the built-in installer if the path fails verification.

**Disconnect** removes the binding and revokes app approvals. **Reconnect** rechecks a cached package before using it. Inf leaves files on disk. A changed binary, plugin version or operation policy can require reconnection. System permissions are managed separately.

## Scope and limits

- Each grant applies to one app process, chat, provider and plugin activation. The same provider can use visible windows of that process across turns. A different chat, provider or process needs a fresh read and approval. The app name and PID are matching hints and cannot authenticate another app's identity.
- Ask the agent to disconnect an app to end that grant. Disable **Computer Use**, disconnect or replace the driver, or restart Core to revoke all grants. Closing the chat view leaves access active. Stopping a turn cannot undo input already delivered.
- The trusted TypeScript plugin exposes `inf_computer_use` to active providers. Before prompting it checks permissions and locally matches window metadata. It reads the accessibility tree only after approval. If approval outlasts the driver deadline, repeat the read. The grant remains valid for the same process.
- Approval uses Inf's chat interaction channel. Any client with permission to answer the interaction can approve. The plugin stores the app name, PID, provider and activation identifier in chat-scoped values. Window titles, control labels and input can reach the provider and chat history. Close sensitive windows. Avoid secrets. Name filters for system, browser, terminal and credential apps cannot identify every sensitive surface.
- `read` accepts an exact app name and optional title. On Windows, `Notepad` also matches `notepad.exe`. The process name can omit the `.exe` suffix and use either case. Partial names never match. For several matches it returns up to 32 window summaries from one process. Read again with a title to obtain controls. `click` and `type` require the app, PID, window ID, title, role and label. Input uses one fresh, unique matching control in background mode. Type supports a single literal line in a supported text field. The tool exposes no screenshot, raw coordinate, shell or arbitrary MCP operation. If an effect is uncertain, inspect the window before acting again. Never replay input automatically. `disconnect` accepts the app name alone.

## Verification from source

Build the matching desktop host and plugin catalog when changing native capabilities. The standard tests use synthetic sessions and a fake executable. Run these commands from the repository root.

```sh
bun run build:core
bun run build:frontend
bun test ./plugins/computer-use/tests ./apps/core/tests/computer-use.test.ts
bun test ./packages/ui-runtime/tests/computer-use.browser.ts
```

Set `INF_TEST_CUA=1` for the Core test to download the current platform's driver into a fresh test profile and probe access, restart, disconnect, reconnect and verify repair. It never requests input or lists windows. To validate a release for every target, download the archives listed in `driver-release.json` under their original filenames into one directory and run the extractor test.

```sh
INF_BINARY_RELEASE="$PWD/plugins/computer-use/driver-release.json" \
INF_BINARY_ARCHIVES=/path/to/archives \
cargo test --locked -p inf-core --lib verify_release_archives -- --ignored --nocapture
```
