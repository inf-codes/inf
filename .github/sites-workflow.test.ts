import { expect, test } from "bun:test";
import {
  expectImages,
  expectProduction,
  matches,
  workflow,
} from "./release-policy";

const sites = await workflow("sites");
const verify = sites.jobs["verify-sites"];
const deploy = sites.jobs["deploy-sites"];

test("Sites supports a standalone manual dispatch and keeps site filters on PR and main", () => {
  expect(sites.name).toBe("Sites");
  expect(sites.on.workflow_dispatch).toEqual({});
  expect(sites.on.push.branches).toEqual(["main"]);
  for (const event of [sites.on.push, sites.on.pull_request]) {
    for (const input of [
      "apps/web/app/page.tsx",
      "apps/docs/content/guide.md",
      "packages/ui/src/styles/themes.css",
      "packages/tsconfig/base.json",
      "plugins-marketplace/marketplace.json",
      "plugins-marketplace/official/index.json",
      `plugins-marketplace/official/${"a".repeat(64)}.json`,
      "package.json",
      "bun.lock",
      "deployment/sites/Dockerfile.dockerignore",
      "deployment/sites/host/build.sh",
    ])
      expect(matches(event, input)).toBe(true);
    for (const input of [
      "Cargo.toml",
      "Cargo.lock",
      "apps/relay/src/lib.rs",
      "packages/transport/src/link.rs",
      "plugins/git/plugin.json",
      "plugins-marketplace/README.md",
      "plugins-marketplace/official/.gitattributes",
      "deployment/relay/compose.yaml",
      ".github/workflows/relay.yml",
      ".github/relay-workflow.test.ts",
      "deployment/sites/README.md",
    ])
      expect(matches(event, input)).toBe(false);
  }
  for (const input of [
    ".github/workflows/sites.yml",
    ".github/sites-workflow.test.ts",
  ]) {
    expect(matches(sites.on.pull_request, input)).toBe(true);
    expect(matches(sites.on.push, input)).toBe(false);
  }
});

test("the two sites ship together without the relay workflow or its release socket", async () => {
  expect(Object.keys(sites.jobs)).toEqual(["verify-sites", "deploy-sites"]);
  expect(verify["runs-on"]).toMatch(/^avrea-/);
  expect(verify.if).toBe(
    "github.event_name != 'push' || !github.event.deleted",
  );
  const commands = verify.steps.map((step) => step.run).join("\n");
  expect(commands).toContain("bun test ./apps/web/tests/sites.browser.ts");
  expect(commands).not.toMatch(
    /cargo |deployment\/relay|service_inputs|relay-workflow/,
  );
  expectImages(verify, ["docs", "web"]);
  expect(deploy.needs).toEqual(["verify-sites"]);
  expectProduction(deploy, "sites", "inf-sites-deploy");
  const script = await Bun.file(
    `${import.meta.dir}/../deployment/sites/host/deploy.sh`,
  ).text();
  expect(script).toContain(".github/workflows/sites.yml");
  expect(script).not.toContain(".github/workflows/relay.yml");
});
