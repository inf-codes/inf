# inf.codes

## Working in this repository

- Use a separate branch and pull request for each independent change. Branch
  from the latest `main`. Review the staged diff before each focused commit
  and preserve other contributors' work.
- Write commits, pull requests and developer documentation in English. Keep
  developer setup in [README.md](README.md) and user help in `apps/docs`.
  Update docs and tests alongside changes to APIs, architecture or checks.
- Keep removals recoverable. On macOS, move each verified path to Trash with
  `/usr/bin/trash <absolute-path>`.
- Use synthetic data for tests. Keep credentials, pairing links, connection
  files, real chats and local user paths out of commits, logs and examples.

## Architecture

- Desktop (Tauri) and mobile (Expo WebView) share the React UI in
  `apps/app-frontend`. Adapt the layout to the available space. Reuse shadcn
  components from `packages/ui` and TypeScript configs from `packages/tsconfig`.
  Keep English and Russian translations in sync.
- Desktop embeds the Rust runtime in `packages/app/runtime`. The same runtime
  powers `apps/server`. Mobile sends actions to the selected node. Keep
  provider processes, project paths and secrets on the owning node.
- Identify chats and projects by node and local ID. Each node publishes only
  its own state. After a disconnect, refresh from the owner. Never retry a
  mutation automatically after `outcome_unknown`. Keep relay messages encrypted
  and use WSS outside loopback tests.
- Built-in plugins compose the initial window. Keep features in `plugins/`,
  use the [plugin SDK](packages/app/plugin-sdk) and keep methods, permissions
  and slots in sync with the [catalog](plugin-marketplace/marketplace.json).
  Only `slot-catalog` and `slot-overlay` start disabled.
- Plugin installation and enablement apply to the device group. Only plugins
  with `required: false`, including `chat-list` and `memory`, can be disabled.
  Keep Settings and the catalog accessible without the sidebar. Enforce
  permissions and plugin state in the handler for UI, CLI, RPC and SDK calls.

## Verification

- Use only the Bun version pinned in [package.json](package.json) for JavaScript
  and TypeScript. Run `bun install --frozen-lockfile` from the root. Use Cargo
  from the root workspace with `--locked`. Keep both lockfiles tracked.
- Never run dev commands or development servers. Start with targeted tests
  such as `bun test ./apps/cli` or `cargo test --locked -p inf-codes-runtime`.
  For broader coverage, `bun run check` runs Biome and TypeScript and
  `bun run test` runs Bun and Cargo workspace tests.
- Use production builds when needed. `bun run build` targets desktop.
  Build the sites separately with `bun run build:web` and `bun run build:docs`.
  Install mobile SDKs or initialize platforms only on request. Get approval
  before accepting licenses.
- [CI and builds](.github/workflows/ci.yml) runs [Quick checks](.github/quick-checks.ts)
  for changed components on pull requests. Branch pushes skip this workflow.
  Manual runs and stable `vX.Y.Z` tags run the full suite. Manual runs default
  to checks and can add test packages on `main` or mobile packages on
  `release/*`. Only stable tags publish releases.
- [Relay and sites](.github/workflows/relay.yml) verifies affected paths on
  pull requests and checks changes on `main` before deployment. Report local
  tests, CI results and device testing separately.
