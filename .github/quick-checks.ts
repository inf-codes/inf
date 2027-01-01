import { $ } from "bun";

export function checksFor(files: string[]) {
  function changed(...patterns: string[]) {
    return patterns.some((pattern) => {
      const glob = new Bun.Glob(pattern);
      return files.some((file) => glob.match(file));
    });
  }

  const ci = changed(
    ".github/quick-checks*.ts",
    ".github/workflows/ci.yml",
    ".github/actions/rust-cache/**",
    ".github/workflows.test.ts",
  );
  // Core embeds the view policy, plugin manifests and publisher key. The
  // frontend also reads plugins and their offline gallery outside Turbo's graph.
  const shared =
    ci ||
    changed(
      "package.json",
      "bun.lock",
      "biome.json",
      "turbo.json",
      "scripts/catalog.ts",
      "packages/{plugin-sdk,ui,ui-runtime,tsconfig}/**",
      "plugins/**",
      "plugins-marketplace/**",
      "apps/web/app/assets/**/*.{png,webp,jpg,jpeg,svg,gif,avif}",
    );
  const cargo = changed(
    "Cargo.toml",
    "Cargo.lock",
    ".cargo/**",
    "rust-toolchain*",
  );
  const desktop = cargo || changed("apps/desktop/src-tauri/**");
  // The CLI has its own Bun tests but no Turbo workspace. Core integration
  // tests exercise it against the real socket and the local relay binary.
  const cli = changed("apps/cli/**");
  const core =
    shared ||
    cargo ||
    cli ||
    changed(
      "apps/core/**",
      "packages/plugin-host/**",
      "packages/transport/{src/**,Cargo.toml}",
    );

  const workspaces: string[] = [];
  const tests: string[] = [];
  if (core) tests.push("./apps/core/tests");
  if (shared || cli) tests.push("./apps/cli");
  if (shared || changed("apps/desktop/**")) {
    workspaces.push("app-desktop");
    tests.push("./apps/desktop/release.test.ts");
  }
  if (shared || changed("apps/mobile/**", "packages/transport/include/**")) {
    workspaces.push("app-mobile");
    tests.push("./apps/mobile");
  }
  if (shared || changed("apps/web/**")) {
    workspaces.push("web");
    tests.push("./apps/web/tests");
  }
  if (shared || changed("apps/docs/**")) {
    workspaces.push("docs");
    tests.push("./apps/docs/tests");
  }
  if (shared) tests.push("./packages", "./plugins");
  else if (changed("packages/transport/**/*.ts"))
    tests.push("./packages/transport");

  // relay.yml runs the relay and transport Rust suites. sites.yml owns the
  // site image builds. A mixed PR still needs the checks for the app itself.
  const crates: string[] = [];
  if (core) crates.push("inf-core", "inf-plugin-host");
  if (desktop) crates.push("inf-desktop");
  const compile = crates.length > 0;
  const rust = compile || changed("**/*.rs", "**/Cargo.toml");
  return {
    ci,
    shared,
    workspaces,
    tests,
    core,
    desktop,
    compile,
    rust,
    crates,
  };
}

if (import.meta.main) {
  const checks = checksFor((await Bun.stdin.text()).split("\0"));
  if (Bun.argv.includes("--plan")) {
    console.log(`compile=${checks.compile}`);
    console.log(`desktop=${checks.desktop}`);
    process.exit(0);
  }
  console.log(checks);

  if (checks.ci)
    await $`bun test ./.github/quick-checks.test.ts ./.github/workflows.test.ts`;
  if (checks.tests.length || checks.desktop) {
    await $`bun install --frozen-lockfile`;
    if (checks.shared) {
      await $`bun run check`;
    } else {
      await $`bun run biome check .`;
      if (checks.workspaces.length) {
        const filters = checks.workspaces.map((name) => `--filter=${name}`);
        await $`bun run turbo run typecheck ${filters}`;
      }
    }
    // build:core prepares the plugin catalog plus all three test binaries.
    // Tauri needs the catalog and compiled frontend before generate_context!.
    if (checks.core) await $`bun run build:core`;
    else if (checks.desktop) await $`bun run build:plugins`;
    if (checks.core || checks.desktop) await $`bun run build:frontend`;
    if (checks.tests.length) await $`bun test ${checks.tests}`;
  }
  if (checks.rust) {
    await $`cargo fmt --all -- --check`;
    await $`cargo metadata --locked --format-version 1 --no-deps > /dev/null`;
    if (checks.compile) {
      const args = checks.crates.flatMap((name) => ["-p", name]);
      await $`cargo test --locked ${args}`;
    }
  }
}
