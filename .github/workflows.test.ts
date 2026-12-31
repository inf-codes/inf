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
  environment?: string | { name: string };
  permissions?: Record<string, string>;
  concurrency?: string;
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
const services = await workflow("relay");

test("the production runner accepts only a verified main SHA over its local socket", () => {
  for (const [key, service, verify, socket] of [
    ["deploy", "relay", "verify", "inf-relay-v1-deploy"],
    ["deploy-sites", "sites", "verify-sites", "inf-sites-deploy"],
  ] as const) {
    const job = services[key];
    expect(job.needs).toEqual(["changes", verify]);
    expect(job.if).toBe(
      `needs.changes.outputs.${service} == 'true' && ` +
        "github.repository == 'inf-codes/inf' && github.ref == 'refs/heads/main' && " +
        "(github.event_name == 'push' || github.event_name == 'workflow_dispatch')",
    );
    expect(job.permissions).toEqual({});
    expect(job.concurrency).toBe(`deploy-${service}-production`);
    const environment = job.environment;
    expect(
      typeof environment === "string" ? environment : environment?.name,
    ).toBe(`${service}-production`);
    expect(job.steps).toHaveLength(1);
    const [step] = job.steps;
    expect(step.uses).toBeUndefined();
    expect(step.env).toBeUndefined();
    expect(step.run).toContain(`client.connect("/run/${socket}.sock")`);
    expect(step.run).toContain('revision = os.environ["GITHUB_SHA"]');
    expect(step.run).toContain('client.sendall(f"{revision}\\n".encode())');
    expect(step.run).not.toMatch(/\$\{\{|subprocess|checkout|docker|secrets/i);
  }
});

test("the new relay uses an isolated Compose project and only the exact v1 route", async () => {
  const steps = services.verify.steps.map((step) => step.run).join("\n");
  expect(steps).toContain("cargo test --locked -p inf-relay -p inf-transport");
  expect(steps).toContain("deployment/relay/host/probe.py --loopback");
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

function expression(value: string) {
  return `\${{ ${value} }}`;
}

test("only iOS compilation can fall back when Avrea lacks the Duo SDK", () => {
  for (const [name, job] of Object.entries({ ...ci, ...services })) {
    const runner = job["runs-on"];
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
    if (name === "deploy" || name === "deploy-sites") {
      expect(runner).toEqual({
        group: "relay-production",
        labels: ["self-hosted", "linux", "x64", "inf-relay"],
      });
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

test("parallel notarization and ConPTY checks still gate publication", () => {
  for (const name of [
    "desktop",
    "desktop-macos",
    "windows-terminal",
    "ios",
    "android",
  ]) {
    expect(ci[name].needs).toContain("web");
    expect(ci[name].needs).toContain("rust");
  }
  expect(ci["desktop-macos"].if).toBe(ci.desktop.if);
  const terminal = ci["windows-terminal"];
  expect(terminal.if).toBe(ci.desktop.if);
  expect(terminal["runs-on"]).toStartWith("avrea-windows-");
  expect(terminal.needs).not.toContain("desktop");
  expect(
    terminal.steps.some((step) =>
      step.run?.includes("terminal::tests::shell_lifecycle -- --exact"),
    ),
  ).toBe(true);
  expect(ci.macos.needs).toContain("desktop-macos");
  expect(ci["android-sign"].needs).toContain("android");
  expect(ci.testflight.needs).toContain("ios");
  for (const job of ["desktop", "windows-terminal", "macos", "android-sign"])
    expect(ci.release.needs).toContain(job);
  for (const name of ["macos", "android-sign", "release", "testflight"]) {
    expect(ci[name].if).toBe("needs.web.outputs.version != ''");
    expect(
      ci[name].steps.some((step) => step.uses?.includes("rust-cache")),
    ).toBe(false);
  }
});

test("the macOS signing runner checks the Avrea transfer before loading keys", () => {
  const producer = ci["desktop-macos"];
  const consumer = ci.macos;
  const upload = producer.steps.find((step) =>
    step.uses?.startsWith("avrea-com/upload-artifact@"),
  );
  const download = consumer.steps.findIndex((step) =>
    step.uses?.startsWith("avrea-com/download-artifact@"),
  );
  expect(upload?.with?.name).toBe("macos-signing-input");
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
    ci["windows-terminal"],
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
