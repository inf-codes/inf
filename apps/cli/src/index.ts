import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createClient } from "@inf.codes/plugin-sdk/rpc";
import { buildPackage } from "./build";

const help = `inf.codes [--node <local-id>] [--target <remote-id>] <plugin> <method> [json]
inf.codes plugins add <path>          Build and trust a local package
inf.codes plugins install <id>        Enable a package across the group
inf.codes plugins enable|disable|uninstall <id>
inf.codes plugins list
inf.codes node view
inf.codes rpc <json | ->              Send a raw JSON-RPC request`;

export async function run(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    options: {
      node: { type: "string", default: "desktop" },
      target: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  const [plugin, method, input] = positionals;
  if (values.help || !plugin) {
    console.log(help);
    return;
  }
  if (!method || positionals.length > 3 || (plugin === "rpc" && input != null))
    throw new Error(help);
  const id = values.node;
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) throw new Error("Invalid node ID");
  const home = process.env.INF_CODES_HOME ?? join(homedir(), ".inf.codes");
  const file = Bun.file(join(home, "run", `${id}.json`));
  if (!(await file.exists()))
    throw new Error(`No local node '${id}'. Start it first or pass --node`);
  const client = createClient(await file.json());

  if (plugin === "rpc") {
    const response = await client.request(
      JSON.parse(method === "-" ? await Bun.stdin.text() : method),
    );
    if (response !== null) console.log(JSON.stringify(response));
    if (response && typeof response === "object" && "error" in response)
      process.exitCode = 1;
    return;
  }

  let payload = null;
  if (plugin === "plugins" && method === "add") {
    if (!input || values.target)
      throw new Error("Supply a local plugin directory without --target");
    payload = await buildPackage(input);
  } else if (
    plugin === "plugins" &&
    ["install", "enable", "disable", "uninstall"].includes(method)
  ) {
    if (!input) throw new Error("Missing plugin ID");
    payload = { id: input };
  } else if (input !== undefined) {
    payload = JSON.parse(input === "-" ? await Bun.stdin.text() : input);
  }
  const result = await client.call(plugin, method, payload, values.target);
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : "RPC failed");
    process.exitCode = 1;
  });
}
