import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  currentWorker,
  pinnedRuntime,
  runtimeFlags,
  verifyProbe,
  workerSources,
} from "./build";
import { acpStdio, checkHandshakes, hostIds, probeEnvironment } from "./worker";

test("only the embedded ACP module can enter its stdio MCP mode", () => {
  const entry = "/$bunfs/root/inf-codes-provider";
  expect(acpStdio([entry, "--mcp-stdio"], entry)).toBe(true);
  for (const args of [
    ["acp-local", "/data"],
    ["codex", "/data"],
    ["--plain-text", "codex"],
    ["--plain-text", "claude-code"],
    ["--self-check"],
  ])
    expect(acpStdio(args, entry)).toBe(false);
  for (const args of [
    ["--mcp-stdio"],
    ["/other/module.js", "--mcp-stdio"],
    ["--plain-text", "--mcp-stdio"],
    ["--probe-hosts", "--mcp-stdio"],
    [entry, "--mcp-stdio", "extra"],
    ["acp", "/data", "--mcp-stdio"],
  ])
    expect(() => acpStdio(args, entry)).toThrow();
});

test("the pinned runtime is embedded regardless of the developer's Bun version", () => {
  const pinned = pinnedRuntime("bun@1.5.0");
  expect(runtimeFlags("1.3.14", pinned)).toEqual(["--target=bun-v1.5.0"]);
  expect(runtimeFlags("1.5.0", pinned)).toEqual([]);
  expect(runtimeFlags("1.6.1", pinned)).toEqual(["--target=bun-v1.5.0"]);
  for (const invalid of ["bun@latest", "bun@^1.5.0", "node@1.5.0", ""]) {
    expect(() => pinnedRuntime(invalid)).toThrow();
  }
});

test("the bridge probe requires an independent v2 and grammar 3 handshake from each host", () => {
  const replies = hostIds.map((id) => ({
    id,
    jsonrpc: "2.0",
    result: { protocolVersion: 2, capabilities: { grammarVersions: [2, 4] } },
  }));
  const lines = (values: unknown[]) =>
    values.map((value) => JSON.stringify(value)).join("\r\n");
  expect(() => checkHandshakes(lines([...replies].reverse()))).not.toThrow();
  expect(() => checkHandshakes(lines(replies.slice(1)))).toThrow();
  expect(() => checkHandshakes(lines([...replies, replies[0]]))).toThrow();
  for (const invalid of [
    { id: "unknown" },
    { jsonrpc: "1.0" },
    { error: { code: -1 } },
    { result: { ...replies[0].result, protocolVersion: 1 } },
    ...[[4, 5], [1, 2], ["2", "4"], [3]].map((grammarVersions) => ({
      result: { protocolVersion: 2, capabilities: { grammarVersions } },
    })),
  ]) {
    const mixed = [{ ...replies[0], ...invalid }, ...replies.slice(1)];
    expect(() => checkHandshakes(lines(mixed))).toThrow();
  }
  expect(() => checkHandshakes("not a JSON-RPC response")).toThrow();
});

test("a bridge with working chat but no plain-text mode cannot pass the publishing gate", () => {
  const chatOnly = { runtime: "1.5.0", protocolVersion: 2, providers: hostIds };
  expect(() => verifyProbe(true, JSON.stringify(chatOnly), "1.5.0")).toThrow();
  const report = { ...chatOnly, plainTextVersion: 1 };
  const line = JSON.stringify(report);
  expect(() => verifyProbe(true, line, "1.5.0")).not.toThrow();
  expect(() => verifyProbe(false, line, "1.5.0")).toThrow();
  expect(() => verifyProbe(true, line, "1.3.14")).toThrow();
  for (const invalid of [
    { protocolVersion: 1 },
    { plainTextVersion: 2 },
    { providers: hostIds.slice(1) },
    { providers: [...hostIds.slice(1), "pi"] },
  ]) {
    const output = JSON.stringify({ ...report, ...invalid });
    expect(() => verifyProbe(true, output, "1.5.0")).toThrow();
  }
  expect(() => verifyProbe(true, "", "1.5.0")).toThrow();
});

test("the source fingerprint covers shared imports and excludes generated files", () => {
  const inputs = [
    "plugins/providers/bridge/text.ts",
    "plugins/agent-cli.ts",
    "plugins/providers/bridge/dist/codex-inline-host.js",
    "plugins/providers/bridge/worker.ts",
    "plugins/providers/bridge/dist/worker.json",
  ];
  const sources = workerSources(inputs);
  expect(sources).toEqual(
    ["text.ts", "../../agent-cli.ts", "worker.ts", "prepare.ts", "build.ts"]
      .map((item) => join(import.meta.dir, item))
      .sort(),
  );
  expect(workerSources(inputs.reverse())).toEqual(sources);
});

test("the desktop requires matching sources and both verified worker copies", async () => {
  const file = import.meta.path;
  const stale = import.meta.resolveSync("./worker");
  const binary = new Bun.CryptoHasher("sha256")
    .update(await Bun.file(file).arrayBuffer())
    .digest("hex");
  const stamp = new Blob([JSON.stringify({ source: "current", binary })]);
  expect(await currentWorker(stamp, "current", [file, file])).toBe(true);
  expect(await currentWorker(stamp, "changed", [file, file])).toBe(false);
  expect(await currentWorker(stamp, "current", [stale, file])).toBe(false);
  expect(await currentWorker(stamp, "current", [file, stale])).toBe(false);
  expect(await currentWorker(stamp, "current", [file, `${file}.missing`])).toBe(
    false,
  );
  expect(await currentWorker(new Blob(), "current", [file, file])).toBe(false);
});

test("the probe has no CLI path or inherited account environment", () => {
  const env = probeEnvironment();
  expect(env.PATH).toBe("");
  expect(env.HOME).toEndWith(".provider-self-check");
  expect(env.USERPROFILE).toBe(env.HOME);
  expect(env.BUN_RUNTIME_TRANSPILER_CACHE_PATH).toBe("0");
  const allowed = new Set([
    "HOME",
    "USERPROFILE",
    "PATH",
    "SystemRoot",
    "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
  ]);
  expect(Object.keys(env).every((key) => allowed.has(key))).toBe(true);
});
