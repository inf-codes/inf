import { expect, test } from "bun:test";
import { published, readFeed } from "../packages/ui-runtime/official-feed";
import {
  expectImages,
  expectProduction,
  matches,
  workflow,
} from "./release-policy";

const sites = await workflow("sites");
const verify = sites.jobs["verify-sites"];
const deploy = sites.jobs["deploy-sites"];

test("the landing page uses a catalog signed by the pinned publisher", async () => {
  const { views, catalog } = await readFeed(published);
  expect(views.length + catalog.servers.length).toBeGreaterThan(0);
});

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
      ".github/workflows/sites.yml",
      "package.json",
      "bun.lock",
      "deployment/sites/Dockerfile.dockerignore",
      "deployment/sites/compose.yaml",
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
  for (const file of ["index.json", `${"a".repeat(64)}.json`]) {
    const path = `plugins-marketplace/official/${file}`;
    expect(matches(sites.on.push, path)).toBe(true);
    expect(matches(sites.on.pull_request, path)).toBe(false);
  }
});

test("the two sites ship together through Compose without the relay workflow", async () => {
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
  expectProduction(deploy, "sites");
  const compose = Bun.YAML.parse(
    await Bun.file(
      `${import.meta.dir}/../deployment/sites/compose.yaml`,
    ).text(),
  ) as { name: string; services: Record<string, unknown> };
  expect(compose.name).toBe("inf-codes-sites");
  for (const [site, port] of [
    ["web", 3100],
    ["docs", 3101],
  ] as const) {
    expect(compose.services[site]).toMatchObject({
      build: {
        context: "../..",
        dockerfile: "deployment/sites/Dockerfile",
        args: { APP: site },
      },
      ports: [`127.0.0.1:${port}:3000`],
    });
  }
});
