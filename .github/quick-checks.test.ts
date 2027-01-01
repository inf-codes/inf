import { expect, test } from "bun:test";
import { checksFor } from "./quick-checks";

test("notes and independent deployment jobs do not trigger app builds", () => {
  for (const file of [
    "README.md",
    "AGENTS.md",
    ".github/workflows/relay.yml",
    ".github/workflows/sites.yml",
    "deployment/relay/Dockerfile",
    "deployment/sites/compose.yaml",
    "apps/relay/src/main.rs",
  ])
    expect(checksFor([file])).toMatchObject({
      ci: false,
      shared: false,
      workspaces: [],
      tests: [],
      compile: false,
    });
  expect(checksFor(["apps/relay/src/main.rs"]).rust).toBe(true);
});

test("app directory names map to the real Turbo names and Bun test paths", async () => {
  const files = [
    "apps/desktop/release.ts",
    "apps/mobile/updates.ts",
    "apps/web/app/page.tsx",
    "apps/docs/content/docs/index.mdx",
    "apps/mobile/bridge.test.ts",
  ];
  const checks = checksFor(files);
  expect(checks.workspaces).toEqual([
    "app-desktop",
    "app-mobile",
    "web",
    "docs",
  ]);
  expect(checks.tests).toEqual([
    "./apps/desktop/release.test.ts",
    "./apps/mobile",
    "./apps/web/tests",
    "./apps/docs/tests",
  ]);
  expect(checks.compile).toBe(false);
  for (const dir of ["desktop", "mobile", "web", "docs"]) {
    const pkg = await Bun.file(
      `${import.meta.dir}/../apps/${dir}/package.json`,
    ).json();
    expect(checks.workspaces).toContain(pkg.name);
    expect(pkg.scripts.typecheck).toBeTruthy();
  }
});

test("CLI, plugin host and Core changes build the local test binaries", () => {
  for (const file of [
    "apps/core/src/turns.rs",
    "apps/core/tests/network.test.ts",
    "apps/cli/index.ts",
    "packages/plugin-host/src/lib.rs",
    "packages/transport/src/wire.rs",
  ]) {
    const checks = checksFor([file]);
    expect(checks.core).toBe(true);
    expect(checks.compile).toBe(true);
    expect(checks.desktop).toBe(false);
    expect(checks.crates).toEqual(["inf-core", "inf-plugin-host"]);
    expect(checks.tests).toContain("./apps/core/tests");
  }
  const cli = checksFor(["apps/cli/index.ts"]);
  expect(cli.tests).toContain("./apps/cli");
  expect(cli.workspaces).toEqual([]);
});

test("shared inputs cover manifests, skills, bundled media and consumers outside Turbo", () => {
  for (const file of [
    "bun.lock",
    "package.json",
    "scripts/catalog.ts",
    "packages/tsconfig/bun.json",
    "packages/ui/src/components/button.tsx",
    "packages/ui-runtime/distribution.json",
    "packages/ui-runtime/publisher.pub",
    "packages/plugin-sdk/src/server.ts",
    "plugins/provider-codex/plugin.json",
    "plugins/inf-control/skills/delegate/SKILL.md",
    "plugins/settings/updates.tsx",
    "plugins-marketplace/marketplace.json",
    "apps/web/app/assets/terminal-phone-en.webp",
  ]) {
    const checks = checksFor([file]);
    expect(checks.shared).toBe(true);
    expect(checks.core).toBe(true);
    expect(checks.tests).toContain("./packages");
    expect(checks.tests).toContain("./plugins");
    expect(checks.tests).toContain("./apps/mobile");
    expect(checks.tests).toContain("./apps/docs/tests");
  }
});

test("native shell builds require Tauri libraries and only requested Cargo suites", () => {
  const native = checksFor(["apps/desktop/src-tauri/src/updates.rs"]);
  expect(native).toMatchObject({
    compile: true,
    desktop: true,
    core: false,
    crates: ["inf-desktop"],
    workspaces: ["app-desktop"],
  });
  const crates = ["inf-core", "inf-plugin-host", "inf-desktop"];
  for (const file of ["Cargo.lock", "Cargo.toml", ".cargo/config.toml"])
    expect(checksFor([file])).toMatchObject({
      desktop: true,
      compile: true,
      crates,
    });
  expect(
    checksFor([
      "apps/desktop/src-tauri/tauri.conf.json",
      "apps/core/src/lib.rs",
    ]).crates,
  ).toEqual(crates);
});

test("transport pairing and the native header reach their consumers in mixed PRs", () => {
  const checks = checksFor([
    "packages/transport/pairing.ts",
    "packages/transport/include/inf_transport.h",
    "apps/relay/src/main.rs",
    "apps/web/tests/installers.test.ts",
  ]);
  expect(checks.workspaces).toEqual(["app-mobile", "web"]);
  expect(checks.tests).toContain("./packages/transport");
  expect(checks.compile).toBe(false);
});

test("CI inputs select the workflow tests and emit both runner decisions from NUL-delimited paths", () => {
  for (const file of [
    ".github/quick-checks.ts",
    ".github/quick-checks.test.ts",
    ".github/workflows/ci.yml",
    ".github/workflows.test.ts",
    ".github/actions/rust-cache/action.yml",
  ])
    expect(checksFor([file])).toMatchObject({
      ci: true,
      shared: true,
      compile: true,
    });
  const plan = (files: string[]) => {
    const result = Bun.spawnSync(
      [process.execPath, `${import.meta.dir}/quick-checks.ts`, "--plan"],
      {
        stdin: Buffer.from(`${files.join("\0")}\0`),
      },
    );
    expect(result.exitCode).toBe(0);
    return result.stdout.toString().trim().split("\n");
  };
  expect(plan(["apps/desktop/src-tauri/src/main.rs"])).toEqual([
    "compile=true",
    "desktop=true",
  ]);
  expect(plan(["notes with spaces.md", "plugins/chat-view/turn.tsx"])).toEqual([
    "compile=true",
    "desktop=false",
  ]);
  expect(plan(["apps/mobile/updates.ts"])).toEqual([
    "compile=false",
    "desktop=false",
  ]);
});
