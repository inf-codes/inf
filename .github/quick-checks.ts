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
  const tinyasr = changed("plugins/voice/engine/**");
  // Shared code also has consumers outside the declared workspace graph:
  // the CLI bundles plugins, Expo imports their models and tests use examples.
  const shared =
    ci ||
    changed(
      "package.json",
      "bun.lock",
      "biome.json",
      "turbo.json",
      "packages/{ui,tsconfig,i18n}/**",
      "packages/app/{plugin-sdk,mobile-bridge}/**",
      "examples/**",
      "plugin-marketplace/**",
      "apps/web/app/assets/*.webp",
      "plugins/**/*.{ts,tsx,json,css}",
      "plugins/*/{server,desktop}.rs",
    );
  const apps = [
    "app-frontend",
    "app-mobile",
    "app-desktop",
    "cli",
    "web",
    "docs",
  ];
  const workspaces = apps.filter((name) => changed(`apps/${name}/**`));
  const tests = workspaces.map((name) => `./apps/${name}`);
  if (
    changed("packages/relay/pairing/**", "packages/relay/production-url.txt")
  ) {
    workspaces.push("@inf.codes/pairing");
    tests.push("./packages/relay/pairing");
  }

  // A mixed PR may already run both suites in relay.yml's verify job.
  const relay = new Bun.Glob(
    "{apps/relay,deployment/relay,packages/relay/protocol}/**",
  );
  const relayVerified =
    changed(".github/workflows/relay.yml", "Cargo.lock", "**/Cargo.toml") ||
    files.some((file) => !file.endsWith(".md") && relay.match(file));

  const cargo = changed("Cargo.toml", "Cargo.lock", ".cargo/**");
  const crates: string[] = [];

  if (cargo || changed("plugins/providers/engine/**")) crates.push("providers");
  if (
    cargo ||
    changed(
      "apps/app-mobile/**/rust/**",
      "packages/app/bridge/{Cargo.toml,src/lib.rs}",
    )
  )
    crates.push("mobile", "bridge");
  if (
    !relayVerified &&
    changed(
      ".cargo/**",
      "packages/relay/sync/**",
      "packages/relay/production-url.txt",
    )
  )
    crates.push("sync", "relay");
  // Only the full workspace check enables the desktop feature and Tauri.
  const plugin = new Bun.Glob("plugins/*/*.rs");
  if (
    cargo ||
    files.some((file) => !file.endsWith("/desktop.rs") && plugin.match(file)) ||
    changed(
      "apps/server/**",
      "packages/app/runtime/**",
      "plugin-marketplace/marketplace.json",
      "plugins/*/instructions.md",
      "plugins/*/schema.*",
      "plugins/voice/fixtures/**",
    )
  )
    crates.push("runtime", "server");

  const rust =
    ci ||
    crates.length > 0 ||
    changed("**/*.rs", "**/Cargo.toml", "apps/app-desktop/src-tauri/**");
  return { ci, shared, workspaces, tests, rust, crates, tinyasr };
}

if (import.meta.main) {
  const files = (await Bun.stdin.text()).split("\0");
  const checks = checksFor(files);
  if (Bun.argv.includes("--plan")) {
    console.log(`compile=${checks.crates.length > 0}`);
    process.exit(0);
  }
  console.log(checks);

  if (checks.ci)
    await $`bun test ./.github/quick-checks.test.ts ./.github/workflows.test.ts`;
  if (checks.tinyasr) {
    await $`rustfmt --edition 2024 --check plugins/voice/engine/main.rs`;
    await $`bun run build:tinyasr --test`;
  }
  if (checks.shared || checks.workspaces.length) {
    await $`bun install --frozen-lockfile`;
    if (files.includes("plugin-marketplace/community.json"))
      await $`bun plugin-marketplace/submit.ts check ${Bun.argv[2] ?? ""}`;
    const filters = checks.workspaces.map((name) => `--filter=${name}`);
    await $`bun run check ${checks.shared ? [] : filters}`;
    await $`bun test ${checks.shared ? [] : checks.tests}`;
  }
  if (checks.rust) {
    await $`cargo fmt --all -- --check`;
    await $`cargo metadata --locked --format-version 1 --no-deps > /dev/null`;
    if (checks.crates.length) {
      const args = checks.crates.flatMap((name) => ["-p", `inf-codes-${name}`]);
      await $`cargo test --locked ${args}`;
    }
  }
}
