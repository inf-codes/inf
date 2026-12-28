import { expect, test } from "bun:test";
import { pinnedRuntime, runtimeFlags, verifyProbe } from "./build";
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

test("a successful compile alone cannot pass the publishing gate", () => {
  const report = { runtime: "1.5.0", protocolVersion: 2, providers: hostIds };
  const line = JSON.stringify(report);
  expect(() => verifyProbe(true, line, "1.5.0")).not.toThrow();
  expect(() => verifyProbe(false, line, "1.5.0")).toThrow();
  expect(() => verifyProbe(true, line, "1.3.14")).toThrow();
  for (const invalid of [
    { protocolVersion: 1 },
    { providers: hostIds.slice(1) },
    { providers: [...hostIds.slice(1), "pi"] },
  ]) {
    const output = JSON.stringify({ ...report, ...invalid });
    expect(() => verifyProbe(true, output, "1.5.0")).toThrow();
  }
  expect(() => verifyProbe(true, "", "1.5.0")).toThrow();
});

test("the probe has no CLI path or inherited account environment", () => {
  const env = probeEnvironment();
  expect(env.PATH).toBe("");
  expect(env.HOME).toEndWith(".provider-self-check");
  expect(env.USERPROFILE).toBe(env.HOME);
  const allowed = new Set(["HOME", "USERPROFILE", "PATH", "SystemRoot"]);
  expect(Object.keys(env).every((key) => allowed.has(key))).toBe(true);
});
