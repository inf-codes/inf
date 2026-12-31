import { expect, test } from "bun:test";
import {
  expectImages,
  expectProduction,
  matches,
  workflow,
} from "./release-policy";

const relay = await workflow("relay");
const { changes, verify, deploy } = relay.jobs;

test("manual Relay, PR and main triggers require no site inputs", () => {
  expect(relay.name).toBe("Relay");
  expect(relay.on.workflow_dispatch).toEqual({});
  expect(relay.on.push.branches).toEqual(["main"]);
  for (const event of [relay.on.push, relay.on.pull_request]) {
    for (const input of [
      "Cargo.lock",
      "Cargo.toml",
      "apps/core/Cargo.toml",
      "apps/relay/src/lib.rs",
      "packages/transport/src/link.rs",
      "deployment/relay/compose.yaml",
      ".github/workflows/relay.yml",
      ".github/relay-workflow.test.ts",
    ])
      expect(matches(event, input)).toBe(true);
    for (const input of [
      "apps/web/app/page.tsx",
      "apps/docs/content/docs.mdx",
      "deployment/sites/host/build.sh",
      "packages/ui/src/index.ts",
      "packages/tsconfig/react.json",
      "package.json",
      "bun.lock",
      ".github/workflows/sites.yml",
      ".github/sites-workflow.test.ts",
      "deployment/relay/README.md",
    ])
      expect(matches(event, input)).toBe(false);
  }
  const selector = changes.steps.find((step) => step.id === "paths");
  expect(selector?.run).toContain(
    'if [[ "$GITHUB_EVENT_NAME" == workflow_dispatch ]]; then\n  echo "relay=true" >> "$GITHUB_OUTPUT"\n  exit 0',
  );
  expect(selector?.run).not.toMatch(/sites|TARGET/);
});

test("only verified main revisions reach the relay socket", () => {
  expect(Object.keys(relay.jobs)).toEqual(["changes", "verify", "deploy"]);
  for (const job of [changes, verify])
    expect(job["runs-on"]).toMatch(/^avrea-/);
  expect(verify.needs).toBe("changes");
  expect(
    verify.steps.some((step) => step.uses === "./.github/actions/rust-cache"),
  ).toBe(true);
  expect(JSON.stringify(verify)).not.toMatch(
    /sites|workflows\.test\.ts|apps\/web|apps\/docs/,
  );
  expect(deploy.needs).toEqual(["changes", "verify"]);
  expectProduction(
    deploy,
    "relay",
    "inf-relay-v1-deploy",
    "needs.changes.outputs.relay == 'true' && ",
  );
  expectImages(verify, ["relay"]);
});

test("the new relay uses an isolated Compose project and only the exact v1 route", async () => {
  const steps = verify.steps.map((step) => step.run).join("\n");
  expect(steps).toContain("cargo test --locked -p inf-relay -p inf-transport");
  expect(steps).toContain("deployment/relay/host/probe.py --loopback");
  expect(steps).toContain("deployment/relay/host/install_test.py");
  expect(deploy.steps[0].run).toContain("deployment/relay/host/install.py");
  const read = (file: string) =>
    Bun.file(`${import.meta.dir}/../deployment/relay/${file}`).text();
  const config = Bun.YAML.parse(await read("compose.yaml")) as {
    name: string;
    services: { relay: Record<string, unknown> };
  };
  expect(config.name).toBe("inf-relay-v1");
  const relay = config.services.relay;
  expect(relay).toMatchObject({
    command: ["serve", "127.0.0.1:7766"],
    network_mode: "host",
    user: "10001:10001",
    read_only: true,
    cap_drop: ["ALL"],
    pull_policy: "never",
  });
  for (const key of [
    "ports",
    "volumes",
    "environment",
    "privileged",
    "secrets",
  ])
    expect(relay).not.toHaveProperty(key);
  expect(JSON.stringify(relay.healthcheck)).toContain("GET /v1 HTTP/1.1");
  const nginx = await read("nginx/relay-v1.conf");
  expect(nginx).toContain("location = /v1 {");
  expect(nginx).toContain('if ($request_uri != "/v1")');
  expect(nginx).toContain("proxy_pass http://127.0.0.1:7766;");
  expect(nginx).not.toMatch(/\/v1\/state|8787|server\s*\{/);
});
