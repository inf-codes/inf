import { expect, test } from "bun:test";
import turbo from "../turbo.json";
import { checksFor } from "./quick-checks";

type Step = {
  id?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
};
type Job = {
  outputs?: Record<string, string>;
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
function expression(value: string) {
  return `\${{ ${value} }}`;
}

test("only macOS signing and the iOS SDK fallback use GitHub-hosted runners", () => {
  for (const [name, job] of Object.entries(ci)) {
    const runner = job["runs-on"];
    if (name === "macos") {
      expect(runner).toBe("macos-26");
      continue;
    }
    if (name === "ios") {
      expect(runner).toBe(expression("needs.rust.outputs.ios_runner"));
      const probe = ci.rust.steps.find((step) => step.run?.includes("--probe"));
      expect(probe?.run).toContain(`runner=${ci.rust["runs-on"]}`);
      expect(probe?.run).toContain("runner=xcode-27");
      expect(job.steps.some((step) => step.run?.includes("--export"))).toBe(
        false,
      );
      continue;
    }
    const labels =
      runner === expression("matrix.runner")
        ? job.strategy?.matrix.include.map((item) => item.runner)
        : [runner];
    expect(labels?.length).toBeGreaterThan(0);
    for (const label of labels ?? []) expect(label).toMatch(/^avrea-/);
  }
});

test("parallel notarization and Windows updater checks still gate publication", () => {
  for (const name of [
    "desktop",
    "desktop-macos",
    "windows-updater",
    "ios",
    "android",
  ]) {
    expect(ci[name].needs).toContain("web");
    expect(ci[name].needs).toContain("rust");
  }
  expect(ci["desktop-macos"].if).toBe(ci.desktop.if);
  const updater = ci["windows-updater"];
  expect(updater.if).toBe(ci.desktop.if);
  expect(updater["runs-on"]).toStartWith("avrea-windows-");
  expect(updater.needs).not.toContain("desktop");
  expect(
    updater.steps.some((step) =>
      step.run?.includes("-p inf-desktop updates::tests"),
    ),
  ).toBe(true);
  expect(ci.macos.needs).toContain("desktop-macos");
  expect(ci["android-sign"].needs).toContain("android");
  expect(ci.testflight.needs).toContain("ios");
  for (const job of ["desktop", "windows-updater", "macos", "android-sign"])
    expect(ci.release.needs).toContain(job);
  for (const name of ["macos", "android-sign", "release", "testflight"]) {
    expect(ci[name].if).toBe("needs.web.outputs.version != ''");
    expect(
      ci[name].steps.some((step) => step.uses?.includes("rust-cache")),
    ).toBe(false);
  }
});

test("the macOS signing runner checks the GitHub artifact before loading keys", () => {
  const producer = ci["desktop-macos"];
  const consumer = ci.macos;
  const upload = producer.steps.find(
    (step) => step.with?.name === "macos-signing-input",
  );
  const download = consumer.steps.findIndex((step) =>
    step.uses?.startsWith("actions/download-artifact@"),
  );
  expect(upload?.uses).toStartWith("actions/upload-artifact@");
  expect(upload?.with?.["retention-days"]).toBe(1);
  expect(consumer.steps[download]?.with?.name).toBe(upload?.with?.name);
  expect(consumer.steps[download]?.with?.["digest-mismatch"]).toBe("error");
  const sender = producer.steps.find((step) => step.id === "macos-input");
  expect(sender?.run).toContain("shasum -a 256");
  expect(producer.outputs?.sha256).toBe(
    expression("steps.macos-input.outputs.sha256"),
  );

  const verify = consumer.steps.findIndex((step) => step.env?.INPUT_SHA256);
  const keys = consumer.steps.findIndex((step) => step.env?.APPLE_CERTIFICATE);
  expect(verify).toBeGreaterThan(download);
  expect(verify).toBeLessThan(keys);
  expect(consumer.steps[verify].env?.INPUT_SHA256).toBe(
    expression("needs.desktop-macos.outputs.sha256"),
  );
  expect(consumer.steps[verify].run).toContain("shasum -a 256");

  const ios = (step: Step) => step.with?.name === "ios-signing-input";
  expect(ci.ios.steps.find(ios)?.uses).toStartWith("actions/upload-artifact@");
  expect(ci.testflight.steps.find(ios)?.uses).toStartWith(
    "actions/download-artifact@",
  );
  const installers = ci.release.steps.find(
    (step) => step.with?.pattern === "release-*",
  );
  expect(installers?.uses).toStartWith("actions/download-artifact@");
});

test("compilation uses Avrea's cache through Cargo and native Turbo tasks", () => {
  expect(checksFor([".github/actions/rust-cache/action.yml"]).ci).toBe(true);
  for (const job of [
    ci.quick,
    ci.rust,
    ci.desktop,
    ci["desktop-macos"],
    ci["windows-updater"],
    ci.android,
    ci.ios,
    ci.services,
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
