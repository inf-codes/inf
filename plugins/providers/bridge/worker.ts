import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { runAgentCli } from "../../agent-cli";
import { buildPackage, PluginBuildError } from "../../plugins/build";
import { transcribe } from "./voice";

export const hostIds = ["acp", "claude-code", "codex", "pi"] as const;

export function probeEnvironment() {
  const home = join(import.meta.dir, ".provider-self-check");
  return {
    HOME: home,
    USERPROFILE: home,
    PATH: "",
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
    ...(process.platform === "win32"
      ? { SystemRoot: process.env.SystemRoot }
      : {}),
  };
}

function provider(id: string) {
  if (id === "codex" || id === "claude-code" || id === "pi") return id;
  if (id.startsWith("acp-") || id === "acp") return "acp";
  throw Error("Unknown provider");
}

function load(id: string) {
  switch (id) {
    case "codex":
      return import("./dist/codex-inline-host.js");
    case "claude-code":
      return import("./dist/claude-code-inline-host.js");
    case "pi":
      return import("./dist/pi-inline-host.js");
    case "acp":
      return import("./dist/acp-inline-host.js");
    default:
      throw Error("Unsupported provider");
  }
}

async function bridge(kind: string) {
  const api = (await load(kind)).experimental_providerBridge;
  if (api.experimental_apiVersion !== 1 || typeof api.handleLine !== "function")
    throw Error("Incompatible provider API");
  return api;
}

// Use the same library and SQL API as the embedded ACP host, in memory only.
// The initialize exchange does not require start(), data directories, provider
// CLIs, credentials or any model call.
async function probeHosts() {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    if (db.prepare("SELECT 1 AS ok").get()?.ok !== 1)
      throw Error("Provider SQLite check failed");
  } finally {
    db.close();
  }
  for (const id of hostIds) {
    const api = await bridge(id);
    api.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "initialize",
        params: {
          protocolVersion: 2,
          grammarVersions: [3, 3],
          client: { name: "inf.codes", version: "0.1.0" },
        },
      }),
    );
  }
}

export function checkHandshakes(output: string) {
  const remaining = new Set<string>(hostIds);
  for (const line of output.trim().split(/\r?\n/)) {
    const reply = JSON.parse(line);
    const versions = reply?.result?.capabilities?.grammarVersions;
    if (
      reply?.jsonrpc !== "2.0" ||
      !remaining.delete(reply.id) ||
      reply.error ||
      reply.result?.protocolVersion !== 2 ||
      !Array.isArray(versions) ||
      versions.length !== 2 ||
      !versions.every(Number.isInteger) ||
      versions[0] > 3 ||
      versions[1] < 3
    )
      throw Error("Incompatible provider handshake");
  }
  if (remaining.size) throw Error("Missing provider handshake");
}

function selfCheck() {
  // All embedded modules write JSON-RPC replies to stdout. Capture the probe
  // in the same executable without patching stdout or starting a real session.
  const source = import.meta.path.endsWith(".ts") ? [import.meta.path] : [];
  const probe = Bun.spawnSync([process.execPath, ...source, "--probe-hosts"], {
    env: probeEnvironment(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  if (!probe.success) throw Error("Provider host or SQLite probe failed");
  checkHandshakes(probe.stdout.toString());

  // A chat handshake alone cannot prove that the private text pipe exists.
  // Point CODEX_HOME at a regular file so no credentials can be loaded.
  const text = Bun.spawnSync(
    [process.execPath, ...source, "--plain-text", "codex"],
    {
      env: { ...probeEnvironment(), CODEX_HOME: process.execPath },
      stdin: Buffer.from('{"provider":"codex"}'),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 5000,
    },
  );
  if (
    !text.success ||
    JSON.parse(text.stdout.toString())?.error !== "auth_required"
  )
    throw Error("Provider plain-text probe failed");
  console.log(
    JSON.stringify({
      runtime: Bun.version,
      protocolVersion: 2,
      plainTextVersion: 1,
      providers: hostIds,
    }),
  );
}

async function serve(id: string, root: string) {
  if (!root || !isAbsolute(root))
    throw Error("Expected an absolute provider data directory");
  const kind = provider(id);
  const api = await bridge(kind);
  const pluginId = `provider-${kind}`;
  const dataDir = join(root, pluginId);
  const tempDir = join(dataDir, "tmp");
  await mkdir(tempDir, { recursive: true, mode: 0o700 });
  api.start?.({ pluginId, dataDir, tempDir });
  if (api.onSigterm) process.once("SIGTERM", api.onSigterm);
  if (api.onSigint) process.once("SIGINT", api.onSigint);
  try {
    for await (const line of console) {
      if (Buffer.byteLength(line) > 4 * 1024 * 1024)
        throw Error("Provider request too large");
      if (line) api.handleLine(line);
    }
  } finally {
    api.onClose?.();
  }
}

// The pinned ACP adapter starts its stdio MCP server with process.execPath,
// its own module path and a flag. In a compiled Bun worker the module path
// is the embedded entry point. Never import a path supplied on the command line.
export function acpStdio(args: string[], entry: string) {
  if (!args.includes("--mcp-stdio")) return false;
  if (args.length !== 2 || args[0] !== entry || args[1] !== "--mcp-stdio")
    throw Error("Invalid ACP stdio entry point");
  return true;
}

if (import.meta.main) {
  if (acpStdio(process.argv.slice(2), import.meta.path)) {
    // The adapter selects its own private MCP transport during module loading.
    await load("acp");
  } else if (process.argv[2] === "--self-check") {
    selfCheck();
  } else if (process.argv[2] === "--probe-hosts") {
    await probeHosts();
  } else if (process.argv[2] === "--build-plugin") {
    // Only the native folder picker supplies these arguments. No provider
    // initialization, package scripts or credentials are needed to compile.
    const [, , , directory, digest] = process.argv;
    if (
      !directory ||
      !isAbsolute(directory) ||
      !/^[a-f0-9]{64}$/.test(digest ?? "")
    )
      throw Error("Expected an absolute plugin directory and manifest digest");
    const result = await buildPackage(directory, digest).catch((error) => ({
      error: error instanceof PluginBuildError ? error.code : "build",
    }));
    await Bun.write(Bun.stdout, JSON.stringify(result));
  } else if (process.argv[2] === "memory" || process.argv[2] === "secret") {
    try {
      await runAgentCli(process.argv.slice(2), true);
    } catch (error) {
      console.error(error instanceof Error ? error.message : "RPC failed");
      process.exitCode = 1;
    }
  } else if (process.argv[2] === "voice") {
    const { default: codex } = await load("codex");
    const input: unknown = await Bun.stdin.json();
    const result = await transcribe(
      input,
      codex.handlers["codex.ai.transcribe"],
    );
    await Bun.write(Bun.stdout, JSON.stringify(result));
  } else if (process.argv[2] === "--plain-text") {
    // No bridge initialization, provider data directory, agent or RPC.
    const { boundedJson, handleText, codexCatalog } = await import("./text");
    const id = process.argv[3];
    if (id !== "codex" && id !== "claude-code")
      throw Error("Unsupported text provider");
    const input = await boundedJson(
      new Response(Bun.stdin.stream()),
      1024 * 1024,
    );
    const result = await handleText(
      id === "codex"
        ? {
            id,
            handlers: (await load(id)).default.handlers,
            catalog: codexCatalog,
          }
        : { id, key: process.env.ANTHROPIC_API_KEY, request: fetch },
      input,
    );
    await Bun.write(Bun.stdout, JSON.stringify(result));
  } else {
    await serve(process.argv[2] ?? "", process.argv[3] ?? "");
  }
}
