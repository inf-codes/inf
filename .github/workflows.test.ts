import { expect, test } from "bun:test";
import turbo from "../turbo.json";
import { checksFor } from "./quick-checks";

type Step = { uses?: string; run?: string; with?: Record<string, unknown> };
type Job = {
  "runs-on": string | { group: string; labels: string[] };
  strategy?: { matrix: { include: { runner: string }[] } };
  needs?: string[];
  if?: string;
  steps: Step[];
};

async function workflow(file: string) {
  const contents = await Bun.file(
    `${import.meta.dir}/workflows/${file}.yml`,
  ).text();
  return (Bun.YAML.parse(contents) as { jobs: Record<string, Job> }).jobs;
}

const ci = await workflow("ci");
const services = await workflow("relay");

test("only iOS compilation can fall back when Avrea lacks the Duo SDK", () => {
  for (const [name, job] of Object.entries({ ...ci, ...services })) {
    const runner = job["runs-on"];
    if (name === "ios") {
      expect(runner).toBe("${{ needs.rust.outputs.ios_runner }}");
      const probe = ci.rust.steps.find((step) => step.run?.includes("--probe"));
      expect(probe?.run).toContain(`runner=${ci.rust["runs-on"]}`);
      expect(probe?.run).toContain("runner=xcode-27");
      expect(job.steps.some((step) => step.run?.includes("--export"))).toBe(
        false,
      );
      continue;
    }
    if (name === "deploy" || name === "deploy-sites") {
      expect(runner).toEqual({
        group: "relay-production",
        labels: ["self-hosted", "linux", "x64", "inf-relay"],
      });
      continue;
    }
    const labels =
      runner === "${{ matrix.runner }}"
        ? job.strategy?.matrix.include.map((item) => item.runner)
        : [runner];
    expect(labels?.length).toBeGreaterThan(0);
    for (const label of labels ?? []) expect(label).toMatch(/^avrea-/);
  }
});

test("parallel notarization still gates publication with every installer", () => {
  for (const name of ["desktop", "desktop-macos", "ios", "android"]) {
    expect(ci[name].needs).toContain("web");
    expect(ci[name].needs).toContain("rust");
  }
  expect(ci["desktop-macos"].if).toBe(ci.desktop.if);
  expect(ci.macos.needs).toContain("desktop-macos");
  expect(ci["android-sign"].needs).toContain("android");
  expect(ci.testflight.needs).toContain("ios");
  for (const job of ["desktop", "macos", "android-sign"])
    expect(ci.release.needs).toContain(job);
  for (const name of ["macos", "android-sign", "release", "testflight"]) {
    expect(ci[name].if).toBe("needs.web.outputs.version != ''");
    expect(
      ci[name].steps.some((step) => step.uses?.includes("rust-cache")),
    ).toBe(false);
  }
});

test("compilation uses Avrea's cache through Cargo and native Turbo tasks", () => {
  expect(checksFor([".github/actions/rust-cache/action.yml"]).ci).toBe(true);
  for (const job of [
    ci.quick,
    ci.rust,
    ci.desktop,
    ci["desktop-macos"],
    ci.android,
    ci.ios,
    ci.services,
    services.verify,
  ])
    expect(
      job.steps.some((step) => step.uses === "./.github/actions/rust-cache"),
    ).toBe(true);

  for (const [name, task] of Object.entries(turbo.tasks)) {
    if (!name.startsWith("app-mobile#build:") || !("passThroughEnv" in task))
      continue;
    expect(task.cache).toBe(false);
    // Tagged builds call the mobile scripts directly, outside Turbo.
    for (const key of ["CARGO_INCREMENTAL", "CARGO_TERM_COLOR"])
      expect(task.passThroughEnv).toContain(key);
    expect(task.passThroughEnv).toContain("RUSTC_WRAPPER");
    expect(task.passThroughEnv).toContain("SCCACHE_WEBDAV_ENDPOINT");
    if (name.includes("ios"))
      expect(task.passThroughEnv).toContain("XCODE_XCCONFIG_FILE");
  }
});

test("each Compose image uses a separate multi-stage cache and stays local", () => {
  const scopes = [];
  for (const job of [services.verify, services["verify-sites"]]) {
    for (const step of job.steps) {
      if (!step.uses?.startsWith("docker/build-push-action@")) continue;
      const options = step.with;
      const source = options?.["cache-from"];
      expect(options?.load).toBe(true);
      expect(options?.push).toBeFalsy();
      expect(options?.["cache-to"]).toBe(`${source},mode=max`);
      scopes.push(String(source).split("scope=")[1]);
    }
  }
  expect(scopes.sort()).toEqual(["docs", "relay", "web"]);
});
