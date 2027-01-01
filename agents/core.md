# Core implementation notes

See [the roadmap](../docs/core-plan.md#roadmap), [server SDK](../packages/plugin-sdk/README.md) and [UI runtime](../packages/ui-runtime/README.md). This checkout includes the embedded and headless Core, the device mesh, the Expo bridge and the plugin workbench. The public website and older release workflows describe other builds.

## Run and verify

- Use Bun from the repository root. `bun install --frozen-lockfile` installs the workspace. The Rust host also requires Git, stable Cargo and the platform's Tauri prerequisites.
- For the developer, `bun run dev` targets only `app-desktop`. Turbo builds the server catalog and React views first. Tauri uses the static assets with no frontend server. Restart the command to rebuild all sources, or use the signed local UI update flow above. Agents should follow the user's standing instruction to avoid running dev commands.
- `bun run build:desktop` produces the release executable and its server resource. The default profile is the Tauri app-local data directory plus `default`. Set `INF_PROFILE` to an absolute, private directory to isolate a run.
- `bun run build:core` produces `target/debug/inf-core` and `apps/desktop/dist/plugins.json`. Substitute `CARGO_TARGET_DIR` for `target` when configured. Server entries are trusted at startup. Build them before starting the process.
- `bun run check`, `bun run test`, `bun run test:views`, `cargo fmt --all -- --check` and `cargo clippy --locked --workspace --all-targets -- -D warnings` cover formatting, types, host, SDK, CLI, real-process integration and browser checks. Run `bun run build:frontend` before Cargo commands that include the desktop crate. The browser test replaces Tauri IPC with a pipe to the real headless executable.
- Verify the task graph without launching Tauri with `bun run turbo query 'query {package(name:"app-desktop"){tasks{items{fullName command directDependencies{items{fullName}}}}}}'`.

## Headless example on macOS and Linux

In one terminal use a separate profile. The profile lock prevents two running owners. For a Tauri profile connect directly with the CLI instead of starting another owner.

```sh
export PROFILE="$PWD/.inf.codes.local/headless"
"${CARGO_TARGET_DIR:-target}/debug/inf-core" --profile "$PROFILE" --plugins apps/desktop/dist/plugins.json --listen
```

In another terminal from the same directory run the following.

```sh
export PROFILE="$PWD/.inf.codes.local/headless"
bun apps/cli/index.ts --profile "$PROFILE" plugin list
bun apps/cli/index.ts --profile "$PROFILE" plugin info inf.projects
bun apps/cli/index.ts --profile "$PROFILE" plugin inf.projects open --path "$PWD" --title "First chat"
```

Without `--listen` the process also reads newline-delimited requests like `{"id":1,"method":"state.snapshot","params":{}}` on stdin and exits at EOF. The Unix CLI discovers the current socket through `<profile>/endpoint`. Each start uses a new private socket directory under `/tmp`. Stale socket paths remain until system cleanup.

## Invariants

- Core owns Git working-copy identity, local network/device/node IDs, messages, turn transitions and a transactional event journal. The full snapshot and cursor share a read lock. A replay of the same operation returns the stored turn. A changed input under the same key fails. On startup active turns become interrupted and are never resent automatically.
- Product policy belongs in TS/JS. The projects plugin composes several entity writes. Conversation picks a stored chat provider when no override is supplied. The echo provider lives under `packages/plugin-sdk/tests/fixtures/echo` and only runs in tests that explicitly load it. The optional Codex, ACP and Claude Code plugins are disabled independently. The picker excludes disconnected or disabled providers. A QuickJS subprocess handles one method with a deadline. Cancellation closes the turn and rejects late output. An already running worker can live until exit or timeout.
- Keep host operations behind the server permission dispatcher. A package gets all its declared supported rights. There is no per-right prompt or toggle. Cross-plugin RPC requires a named export and a matching `rpc:plugin/method` permission. Server packages have separate SQL databases and revisioned values. Never edit a migration that has already shipped.
- The UI distribution controls ownership of the mandatory root. Trusted React views share the WebView, React and the local snapshot. Their permissions are descriptive. A signed local view update can replace the same slot set without restarting Core. Packaged server changes require rebuilding the catalog and restarting Core. The [marketplace directory](../plugins-marketplace/README.md) maps IDs to repositories. It is independent of local UI updates and separately configured server package mirrors. A replacement test exercises a different TS policy on the same Rust executable.

## Navigation and verification

- The [shell](chat-shell.md), [composer](chat-composer.md) and [renderer](chat-renderer.md) matrices link the original components to their plugins, tests and remaining gaps. See the parent of `d05ceba0` for source.
- Run `INF_TEST_CODEX="$(command -v codex)" bun run test:views` to include the installed app-server. The test uses an isolated CLI home and a local Responses endpoint. `INF_MARKET_BROWSER=1 bun run test` enables the optional marketplace checks.
- See [relay operations](../apps/relay/README.md), [device transport](../packages/transport/README.md) and the [mobile build](../apps/mobile/README.md). A transfer hands off eligible pending jobs. Live agent processes and unsent drafts stay on the originating client.
- The native picker can install [isolated folder plugins](../packages/plugin-sdk/README.md#install-from-a-local-folder). Keep their worker, UI projection, database and installation state separate from publisher-signed releases. The browser and Core coverage lives in `packages/ui-runtime/tests/isolated.browser.ts` and `apps/core/tests/isolated_folder.rs`.
- Remaining work includes a published catalog service, physical device checks and further parity work listed in the matrices.
