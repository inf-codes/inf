import { expect } from "bun:test";

type Step = {
  id?: string;
  uses?: string;
  shell?: string;
  run?: string;
  with?: Record<string, unknown>;
};
type Job = {
  if: string;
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

export function expectProduction(
  job: Job,
  service: string,
  socket: string,
  gate = "",
) {
  expect(job.if).toBe(
    gate +
      "github.repository == 'inf-codes/inf' && github.ref == 'refs/heads/main' && " +
      "(github.event_name == 'push' || github.event_name == 'workflow_dispatch')",
  );
  expect(job.permissions).toEqual({});
  expect(job.concurrency).toBe(`deploy-${service}-production`);
  expect(job["runs-on"]).toEqual({
    group: "relay-production",
    labels: ["self-hosted", "linux", "x64", "inf-relay"],
  });
  const environment = job.environment;
  expect(
    typeof environment === "string" ? environment : environment?.name,
  ).toBe(`${service}-production`);
  expect(job.steps).toHaveLength(1);
  const [step] = job.steps;
  expect(Object.keys(step).sort()).toEqual(["name", "run", "shell"]);
  expect(step.shell).toBe("python3 -I {0}");
  expect(step.run).toContain(`client.connect("/run/${socket}.sock")`);
  expect(step.run).toContain('revision = os.environ["GITHUB_SHA"]');
  expect(step.run).toContain('client.sendall(f"{revision}\\n".encode())');
  expect(step.run).not.toMatch(/\$\{\{|subprocess|checkout|docker|secrets/i);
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
