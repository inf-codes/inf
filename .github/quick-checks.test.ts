import { expect, test } from "bun:test";
import { checksFor } from "./quick-checks";

test("developer notes need no install, published guides get their own tests", () => {
  expect(checksFor(["README.md", "AGENTS.md", "CLAUDE.md"])).toMatchObject({
    shared: false,
    workspaces: [],
    rust: false,
  });
  expect(checksFor(["apps/docs/content/docs/mobile.mdx"])).toMatchObject({
    shared: false,
    workspaces: ["docs"],
    tests: ["./apps/docs"],
    rust: false,
  });
});

test("mixed changes keep both app checks and include the shared relay address", () => {
  const checks = checksFor([
    "apps/cli/src/build.ts",
    "apps/app-mobile/src/updates.ts",
    "packages/relay/production-url.txt",
  ]);
  expect(checks.workspaces).toEqual([
    "app-mobile",
    "cli",
    "@inf.codes/pairing",
  ]);
  expect(checks.crates).toEqual(["sync", "relay"]);
});

test("common inputs include consumers outside the package graph", () => {
  for (const path of [
    "bun.lock",
    "package.json",
    "packages/tsconfig/bun.json",
    "packages/ui/src/components/button.tsx",
    "packages/app/plugin-sdk/index.ts",
    "plugins/plugins/build.ts",
    "examples/chat-count/app.tsx",
    "plugin-marketplace/marketplace.json",
    "plugin-marketplace/community.json",
    "apps/web/app/assets/terminal-phone-en.webp",
  ])
    expect(checksFor([path]).shared).toBe(true);
});

test("Rust inputs include embedded resources and avoid repeating relay.yml", () => {
  expect(checksFor(["plugins/voice/engine/main.rs"]).tinyasr).toBe(true);
  expect(checksFor(["plugins/voice/engine/version.txt"]).tinyasr).toBe(true);
  expect(checksFor(["plugins/voice/recording.ts"]).tinyasr).toBe(false);
  expect(checksFor(["plugins/memory/instructions.md"]).crates).toContain(
    "runtime",
  );
  expect(checksFor(["plugins/providers/engine/src/lib.rs"]).crates).toEqual([
    "providers",
  ]);
  expect(checksFor(["Cargo.lock"]).crates).toEqual([
    "providers",
    "mobile",
    "bridge",
    "runtime",
    "server",
  ]);
  expect(checksFor(["apps/relay/src/lib.rs"])).toMatchObject({
    rust: true,
    crates: [],
    shared: false,
  });
});

test("mixed relay changes and desktop-only modules avoid unrelated Cargo suites", () => {
  const sync = "packages/relay/sync/src/link.rs";
  for (const path of [
    "apps/relay/src/lib.rs",
    "packages/relay/sync/Cargo.toml",
    "Cargo.lock",
    ".github/workflows/relay.yml",
  ])
    expect(checksFor([sync, path]).crates).not.toContain("sync");
  expect(checksFor([sync, "deployment/relay/README.md"]).crates).toContain(
    "sync",
  );
  expect(
    checksFor([
      "plugins/settings/desktop.rs",
      "packages/app/bridge/src/desktop.rs",
    ]),
  ).toMatchObject({ rust: true, crates: [] });
  expect(checksFor(["plugins/memory/server.rs"]).crates).toContain("runtime");
  expect(checksFor(["packages/app/bridge/src/lib.rs"]).crates).toContain(
    "bridge",
  );
});
