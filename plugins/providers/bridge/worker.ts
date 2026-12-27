import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { transcribe } from "./voice";

function provider(id: string) {
  if (id === "codex" || id === "claude-code" || id === "pi") return id;
  if (id.startsWith("acp-") || id === "acp") return "acp";
  throw Error("Unknown provider");
}

function load(id: string) {
  switch (id) {
    case "codex":
      return import("./dist/codex-host.js");
    case "claude-code":
      return import("./dist/claude-code-host.js");
    case "pi":
      return import("./dist/pi-host.js");
    case "acp":
      return import("./dist/acp-host.js");
    default:
      throw Error("Unsupported provider");
  }
}

async function serve(id: string, root: string) {
  if (!root || !isAbsolute(root))
    throw Error("Expected an absolute provider data directory");
  const kind = provider(id);
  const api = (await load(kind)).experimental_providerBridge;
  if (api.experimental_apiVersion !== 1)
    throw Error("Incompatible provider API");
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

if (process.argv[2] === "voice") {
  const { default: codex } = await load("codex");
  const input: unknown = await Bun.stdin.json();
  const result = await transcribe(input, codex.handlers["codex.ai.transcribe"]);
  await Bun.write(Bun.stdout, JSON.stringify(result));
} else {
  await serve(process.argv[2] ?? "", process.argv[3] ?? "");
}
