import { expect, test } from "bun:test";

const raw = await Bun.file(
  `${import.meta.dir}/workflows/official-plugins.yml`,
).text();
type Step = {
  if?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
};
type Job = {
  if: string;
  permissions?: Record<string, string>;
  steps: Step[];
  environment?: string;
  needs?: string;
};
const {
  jobs: { build, publish, "refresh-sites": refresh },
  on,
  permissions,
  concurrency,
} = Bun.YAML.parse(raw) as {
  jobs: { build: Job; publish: Job; "refresh-sites": Job };
  on: object;
  permissions: object;
  concurrency: object;
};

test("only main pushes start the official plugin publisher, never its own catalog changes", () => {
  expect(on).toEqual({
    push: {
      branches: ["main"],
      "paths-ignore": ["plugins-marketplace/official/**"],
    },
  });
  expect(concurrency).toEqual({
    group: "official-plugins-main",
    "cancel-in-progress": false,
  });
  for (const job of [build, publish]) {
    expect(job.if).toContain("github.repository == 'inf-codes/inf'");
    expect(job.if).toContain("github.ref == 'refs/heads/main'");
    expect(job.if).toContain("github.event_name == 'push'");
    expect(
      job.steps.find((step) => step.uses?.startsWith("actions/checkout@"))
        ?.with?.["persist-credentials"],
    ).toBeFalse();
    for (const step of job.steps)
      if (step.uses) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
  }
});

test("the publisher checks the public listings before uploading generated JSON", async () => {
  const ci = Bun.YAML.parse(
    await Bun.file(`${import.meta.dir}/workflows/ci.yml`).text(),
  ) as { on: { pull_request: object } };
  expect(ci.on.pull_request).toEqual({
    "paths-ignore": ["plugins-marketplace/official/*.json"],
  });
  const listing = build.steps.findIndex((step) =>
    step.run?.includes("bun test ./apps/web/tests/plugin-catalog.test.ts"),
  );
  const upload = build.steps.findIndex((step) =>
    step.uses?.startsWith("actions/upload-artifact@"),
  );
  expect(listing).toBeGreaterThan(0);
  expect(listing).toBeLessThan(upload);
  expect(build.steps[listing].if).toBe("steps.pack.outputs.changed == 'true'");
  expect(build.steps[listing].run).toStartWith(
    'cp "$RUNNER_TEMP/feed/candidate/"*.json plugins-marketplace/official/',
  );
});

test("the publisher and its repository write token stay isolated from the build", () => {
  expect(permissions).toEqual({ contents: "read" });
  expect(build.permissions).toBeUndefined();
  expect(build.environment).toBeUndefined();
  expect(JSON.stringify(build)).not.toMatch(/secrets\.|github\.token/);
  expect(
    build.steps.find((step) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    )?.with?.path,
  ).toEndWith("/feed/candidate/");
  expect(publish.needs).toBe("build");
  expect(publish.if).toContain("needs.build.outputs.changed == 'true'");
  expect(publish.permissions).toEqual({
    contents: "write",
    "pull-requests": "write",
  });
  expect(publish.environment).toBe("official-plugins");
  expect(
    publish.steps.find((step) =>
      step.uses?.startsWith("actions/download-artifact@"),
    )?.with?.["digest-mismatch"],
  ).toBe("error");
  const privileged = publish.steps.filter((step) => step.env);
  expect(privileged.map((step) => Object.keys(step.env ?? {}))).toEqual([
    ["INF_PLUGIN_PUBLISHER_PEM"],
    ["GH_TOKEN"],
  ]);
  expect(privileged[0].run).toContain(
    "--no-install --no-macros packages/ui-runtime/auto-official.ts sign",
  );
  expect(privileged[1].run).toEndWith("--pull-request");
  expect(JSON.stringify(publish)).not.toMatch(
    /bun install|--publish\b|--admin\b|--force\b/,
  );
});

test("only a merged catalog dispatches Sites without access to the signing key", () => {
  expect(refresh.needs).toBe("publish");
  expect(refresh.if).toBe("needs.publish.outputs.merged == 'true'");
  expect(refresh.permissions).toEqual({ actions: "write" });
  expect(refresh.environment).toBeUndefined();
  expect(refresh.steps).toHaveLength(1);
  expect(refresh.steps[0].run).toBe(
    "gh workflow run sites.yml --repo inf-codes/inf --ref main",
  );
  expect(refresh.steps[0].env).toEqual({ GH_TOKEN: `\${{ github.token }}` });
});
