import { expect } from "bun:test";

type Step = {
  id?: string;
  if?: string;
  env?: Record<string, string>;
  uses?: string;
  shell?: string;
  run?: string;
  with?: Record<string, unknown>;
};
type Job = {
  if: string;
  env?: Record<string, string>;
  "runs-on": string | { group: string; labels: string[] };
  steps: Step[];
  needs?: string | string[];
  permissions?: Record<string, string>;
  environment?: string | { name: string };
  concurrency?: string;
};
type Filters = { paths: string[] };

// Each test reads only the workflow whose jobs it verifies.
export async function workflow(file: string) {
  const contents = await Bun.file(
    `${import.meta.dir}/workflows/${file}.yml`,
  ).text();
  return Bun.YAML.parse(contents) as {
    name: string;
    on: {
      push: Filters & { branches: string[] };
      pull_request: Filters;
      workflow_dispatch: Record<string, unknown>;
    };
    jobs: Record<string, Job>;
  };
}

export function matches({ paths }: Filters, file: string) {
  let include = false;
  for (const pattern of paths) {
    const exclude = pattern.startsWith("!");
    if (new Bun.Glob(exclude ? pattern.slice(1) : pattern).match(file))
      include = !exclude;
  }
  return include;
}

export function expectProduction(job: Job, service: string, gate = "") {
  expect(job.if).toBe(
    gate +
      "github.repository == 'inf-codes/inf' && github.ref == 'refs/heads/main' && " +
      "(github.event_name == 'push' || github.event_name == 'workflow_dispatch')",
  );
  expect(job.permissions).toEqual({ contents: "read" });
  expect(job.concurrency).toBe(`deploy-${service}-production`);
  expect(job["runs-on"]).toEqual({
    group: "relay-production",
    labels: ["self-hosted", "linux", "x64", "inf-relay"],
  });
  const environment = job.environment;
  expect(
    typeof environment === "string" ? environment : environment?.name,
  ).toBe(`${service}-production`);
  const tag = `${service.toUpperCase()}_TAG`;
  expect(job.env).toEqual({
    DOCKER_CONTEXT: "rootless",
    COMPOSE_FILE: `deployment/${service}/compose.yaml`,
    [tag]: `\${{ github.sha }}`,
  });
  const [checkout, freshness, previous, update, rollback] = job.steps;
  expect(checkout.uses).toMatch(/^actions\/checkout@[a-f0-9]{40}$/);
  expect(checkout.with?.["persist-credentials"]).toBe(false);
  expect(freshness.run).toContain("git fetch --no-tags --depth=1 origin main");
  expect(freshness.run).toContain(
    "git diff --exit-code --name-only HEAD FETCH_HEAD",
  );
  expect(freshness.run).toContain(`deployment/${service}`);
  expect(previous.run).toContain("docker compose images --format json");
  expect(update.run).toBe(
    "docker compose up -d --build --wait --wait-timeout 90",
  );
  expect(rollback.if).toContain("steps.update.outcome == 'failure'");
  expect(rollback.env?.[tag]).toBe(`\${{ steps.previous.outputs.tag }}`);
  expect(rollback.run).toContain("docker compose up -d --no-build --wait");
  expect(JSON.stringify(job.steps)).not.toMatch(
    /\.sock|sudo |deploy\.(py|sh)|secrets\./,
  );
}

export function expectImages(job: Job, scopes: string[]) {
  const images = job.steps.filter((step) =>
    step.uses?.startsWith("docker/build-push-action@"),
  );
  const actual = images.map(({ with: options }) => {
    const source = options?.["cache-from"];
    expect(options?.load).toBe(true);
    expect(options?.push).toBeFalsy();
    expect(options?.["cache-to"]).toBe(`${source},mode=max`);
    return String(source).split("scope=")[1];
  });
  expect(actual.sort()).toEqual(scopes);
}
