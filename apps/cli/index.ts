import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname, resolve } from "node:path";

const usage = `bun apps/cli/index.ts --profile <path> plugin list
bun apps/cli/index.ts --profile <path> plugin info <id>
bun apps/cli/index.ts --profile <path> plugin <id> <method> [--field value ... | --json '{"field":42}']

Requires a running Core for the profile. Flags pass strings. Use --json for typed fields.`;

type Command = {
  profile: string;
  method: "plugins.list" | "plugin.call";
  params: Record<string, unknown>;
  selectPlugin?: string;
};

class CliError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function argumentsObject(args: string[]): Record<string, unknown> {
  if (args[0] === "--json") {
    if (args.length === 2) {
      try {
        const value = JSON.parse(args[1]);
        if (value && typeof value === "object" && !Array.isArray(value))
          return value;
      } catch {
        // The same diagnostic covers malformed JSON and other JSON values.
      }
    }
    throw new CliError("usage", "Pass a single JSON object with --json");
  }
  const fields: Record<string, string> = Object.create(null);
  for (let i = 0; i < args.length; i += 2) {
    const key = /^--([A-Za-z][A-Za-z0-9_-]*)$/.exec(args[i])?.[1];
    const value = args[i + 1];
    if (
      !key ||
      key === "json" ||
      key in fields ||
      value === undefined ||
      value.startsWith("--")
    ) {
      throw new CliError(
        "usage",
        "Pass each --field value once, or supply --json",
      );
    }
    fields[key] = value;
  }
  return fields;
}

export function parse(argv: string[]): Command {
  const [flag, profile, group, plugin, method, ...rest] = argv;
  if (flag !== "--profile" || !profile || group !== "plugin" || !plugin) {
    throw new CliError("usage", usage);
  }
  if (plugin === "list" && argv.length === 4) {
    return { profile, method: "plugins.list", params: {} };
  }
  if (plugin === "info" && method && !rest.length) {
    return {
      profile,
      method: "plugins.list",
      params: {},
      selectPlugin: method,
    };
  }
  if (
    !method ||
    plugin === "info" ||
    plugin === "list" ||
    plugin.startsWith("-") ||
    method.startsWith("-")
  ) {
    throw new CliError("usage", usage);
  }
  return {
    profile,
    method: "plugin.call",
    params: { plugin, method, params: argumentsObject(rest) },
  };
}

export function decode(command: Command, frame: string): unknown {
  const response: {
    id?: number;
    result?: unknown;
    error?: { code: string; message: string };
  } = JSON.parse(frame);
  if (response?.id !== 1 || !("result" in response || "error" in response)) {
    throw new CliError("protocol_error", "Unexpected Core response");
  }
  if (response.error) {
    throw new CliError(response.error.code, response.error.message);
  }
  if (!command.selectPlugin) return response.result;
  if (!Array.isArray(response.result))
    throw new CliError("protocol_error", "Expected plugin list");
  const item = response.result.find(
    (plugin) => plugin.id === command.selectPlugin,
  );
  if (!item)
    throw new CliError(
      "plugin_not_found",
      `Unknown plugin '${command.selectPlugin}'`,
    );
  return item;
}

export async function endpoint(profile: string): Promise<string> {
  const uid = process.getuid?.();
  if (uid === undefined)
    throw new CliError("unsupported", "Local sockets require Unix");
  const invalid = (reason: string) => new CliError("invalid_endpoint", reason);
  const file = resolve(profile, "endpoint");
  const entry = await lstat(file);
  if (
    !entry.isFile() ||
    entry.uid !== uid ||
    entry.nlink !== 1 ||
    (entry.mode & 0o7777) !== 0o600
  ) {
    throw invalid("Expected a private endpoint file owned by the current user");
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  let path: string;
  try {
    const opened = await handle.stat();
    if (
      opened.dev !== entry.dev ||
      opened.ino !== entry.ino ||
      opened.size > 128
    ) {
      throw invalid("Invalid or changed endpoint file");
    }
    path = await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
  if (!/^\/tmp\/inf-[0-9a-f]{32}\/rpc$/.test(path)) {
    throw invalid("Unexpected Core socket path");
  }
  const directory = await lstat(dirname(path));
  if (
    !directory.isDirectory() ||
    directory.uid !== uid ||
    (directory.mode & 0o7777) !== 0o700
  ) {
    throw invalid("Expected a private Core socket directory");
  }
  const socket = await lstat(path);
  if (!socket.isSocket() || socket.uid !== uid) {
    throw invalid("Expected a Core socket owned by the current user");
  }
  return path;
}

// A fresh local connection per call. Disconnecting leaves the node and its turns running.
async function request(command: Command): Promise<string> {
  const path = await endpoint(command.profile);
  const frame = JSON.stringify({
    id: 1,
    method: command.method,
    params: command.params,
  });
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path });
    const timer = setTimeout(() => {
      socket.destroy(
        new CliError("timeout", "Core did not respond within 15 seconds"),
      );
    }, 15_000);
    const chunks: Buffer[] = [];
    let size = 0;
    socket.on("connect", () => socket.write(`${frame}\n`));
    socket.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) {
        socket.destroy(
          new CliError("protocol_error", "Response exceeds 4 MiB"),
        );
        return;
      }
      const newline = chunk.indexOf(10);
      if (newline === -1) {
        chunks.push(chunk);
        return;
      }
      chunks.push(chunk.subarray(0, newline));
      resolve(Buffer.concat(chunks).toString("utf8"));
      socket.destroy();
    });
    socket.on("error", reject);
    socket.on("close", () => {
      clearTimeout(timer);
      reject(
        new CliError("protocol_error", "Core disconnected before replying"),
      );
    });
  });
}

if (import.meta.main) {
  const argv = Bun.argv.slice(2);
  if (argv.length === 1 && argv[0] === "--help") {
    console.log(usage);
  } else {
    try {
      const command = parse(argv);
      const result = decode(command, await request(command));
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      const { code, message }: NodeJS.ErrnoException =
        error instanceof Error ? error : new Error(String(error));
      console.error(JSON.stringify({ code: code ?? "cli_error", message }));
      process.exitCode = code === "usage" ? 2 : 1;
    }
  }
}
