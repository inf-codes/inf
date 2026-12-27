import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createClient } from "@inf.codes/plugin-sdk/rpc";
import { memoryHelp, parseMemory } from "./memory/cli";
import { parseSecret, runSecret, secretHelp } from "./secrets/cli";

const nodeId = /^[a-z][a-z0-9-]{0,31}$/;

// The installed provider executable doubles as the agent CLI. Both entry
// points call the same handlers as the desktop and phone, without stdout
// ever containing a connection token.
export async function runAgentCli(args: string[], embedded = false) {
  let index = 0;
  let duplicate = false;
  let node: string | undefined;
  let target: string | undefined;
  while (index < args.length) {
    const [option, ...parts] = args[index].split("=");
    if (option === "--json") {
      index++;
      continue;
    }
    if (!["--node", "--target", "--machine", "--host"].includes(option)) break;
    const value = parts.length ? parts.join("=") : args[++index];
    if (option === "--node" ? node !== undefined : target !== undefined)
      duplicate = true;
    if (option === "--node") node = value;
    else target = value;
    index++;
  }
  const plugin = args[index];
  if (plugin !== "memory" && plugin !== "secret") return false;
  if (duplicate) throw Error("Specify a single node and a single target");
  const rest = args.slice(index + 1);
  if (!rest.length || rest.includes("--help") || rest.includes("-h")) {
    console.log(plugin === "secret" ? secretHelp : memoryHelp);
    return true;
  }
  const chatId = process.env.INF_CODES_AGENT_CHAT;
  if (embedded && (!chatId || !process.env.INF_CODES_AGENT_NODE))
    throw Error("Run this command inside an inf.codes chat");
  if (chatId && (node !== undefined || target !== undefined))
    throw Error("This command is bound to the current chat");
  node ??= chatId ? process.env.INF_CODES_AGENT_NODE : "desktop";
  if (
    !node ||
    !nodeId.test(node) ||
    (target !== undefined && !nodeId.test(target))
  )
    throw Error("Invalid node ID");
  const home = process.env.INF_CODES_HOME ?? join(homedir(), ".inf.codes");
  const path =
    (chatId && process.env.INF_CODES_AGENT_RPC) ||
    join(home, "run", `${node}.json`);
  if (!isAbsolute(path)) throw Error("Expected an absolute local RPC path");
  const file = Bun.file(path);
  const command =
    plugin === "secret"
      ? parseSecret(rest, chatId, process.env.INF_CODES_AGENT_TURN)
      : parseMemory(rest, chatId);
  if (!(await file.exists())) throw Error("Local node unavailable");
  const client = createClient(await file.json());
  const result =
    "names" in command
      ? await runSecret(client.call, command, target)
      : await client.call(plugin, command.method, command.payload, target);
  console.log(JSON.stringify(result));
  return true;
}
