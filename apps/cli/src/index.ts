import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";
import { createClient } from "@inf.codes/plugin-sdk/rpc";
import { runAgentCli } from "../../../plugins/agent-cli";
import { concurrencyCommand } from "../../../plugins/concurrency-limit/cli";
import {
  notificationCommand,
  notificationHelp,
} from "../../../plugins/push-notifications/cli";
import { acpCommand } from "./acp";
import { buildPackage } from "./build";
import { terminalQr } from "./devices";
import { pluginCommand } from "./marketplace";
import { Registry } from "./marketplace-registry";
import { providerCommand } from "./providers";

const help = `inf.codes [--node <local-id>] [--target <remote-id>] <plugin> <method> [json]
inf.codes plugins add <path>          Build and trust a local package
inf.codes plugins search [query]      Search approved and marketplace packages
inf.codes plugins info <id[@marketplace]>
inf.codes plugins install <id[@marketplace]> [--yes]
                                     Review external code permissions, then use --yes to trust it for the group
inf.codes plugins enable|disable|uninstall <id>
inf.codes plugins list
inf.codes memory --help              Search and manage global or project memory
inf.codes secret request --help      Request credentials in a chat's masked form
inf.codes marketplace list
inf.codes marketplace add <community | path:directory | https://host/marketplace.json>
inf.codes marketplace refresh [name]
inf.codes marketplace enable|disable|remove <name>
inf.codes provider list [--all] [--machine <node>] [--json]
inf.codes provider models [provider-id] [--machine <node>] [--json]
inf.codes provider enable|disable <provider-id>
inf.codes provider health|usage|commands <provider-id> [--machine <node>]
inf.codes concurrency-limit status [--json]
inf.codes concurrency-limit global [unlimited|0..10000] [--json]
inf.codes concurrency-limit host <node> [auto|0..10000] [--json]
inf.codes push-notifications --help   Send, test and configure notifications
inf.codes acp registry [--refresh]
inf.codes acp add <agent-id> [--yes]
inf.codes acp remove <agent-id>
inf.codes devices list                Show authenticated connections to the local node
inf.codes devices qr <phone-id> [--json]
                                     Display a private pairing QR in this terminal
inf.codes node view
inf.codes rpc <json | ->              Send a raw JSON-RPC request`;

export async function run(args: string[]) {
  if (await runAgentCli(args)) return;
  const { positionals, values } = parseArgs({
    args,
    options: {
      node: { type: "string", default: "desktop" },
      target: { type: "string" },
      yes: { type: "boolean" },
      all: { type: "boolean" },
      json: { type: "boolean" },
      refresh: { type: "boolean" },
      machine: { type: "string" },
      host: { type: "string" },
      title: { type: "string" },
      body: { type: "string" },
      chat: { type: "string" },
      level: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  const [plugin, method, input] = positionals;
  if (plugin === "push-notifications" && (values.help || !method)) {
    console.log(notificationHelp);
    return;
  }
  if (
    plugin !== "push-notifications" &&
    [values.title, values.body, values.chat, values.level].some(
      (v) => v !== undefined,
    )
  )
    throw Error("Use notification flags with push-notifications");
  if (values.help || !plugin) {
    console.log(help);
    return;
  }
  const search = plugin === "plugins" && method === "search";
  const limits =
    plugin === "concurrency-limit" &&
    ["status", "global", "host"].includes(method);
  if (
    !method ||
    (!search && !limits && positionals.length > 3) ||
    (plugin === "rpc" && input != null)
  )
    throw new Error(help);
  const id = values.node;
  if (
    [values.target, values.machine, values.host].filter((v) => v !== undefined)
      .length > 1
  )
    throw new Error("Specify a single target machine");
  values.target ??= values.machine ?? values.host;
  if (values.all && plugin !== "provider")
    throw new Error("Use --all with provider list");
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) throw new Error("Invalid node ID");
  if (
    values.target !== undefined &&
    !/^[a-z][a-z0-9-]{0,31}$/.test(values.target)
  )
    throw new Error("Invalid target ID");
  const home = process.env.INF_CODES_HOME ?? join(homedir(), ".inf.codes");
  if (!isAbsolute(home)) throw new Error("INF_CODES_HOME must be absolute");
  const file = Bun.file(join(home, "run", `${id}.json`));
  if (plugin === "acp") {
    if (values.target) throw Error("ACP commands manage local agents only");
    const result = await acpCommand(home, method, input, values);
    if (method !== "registry" && (await file.exists())) {
      // The local change is already durable. A stopped node can pick it up on
      // its next launch and is never a reason to run the operation twice.
      try {
        await createClient(await file.json()).call("providers", "list");
      } catch {
        console.warn(
          "Saved locally. The provider list will refresh when this node reconnects.",
        );
      }
    }
    console.log(JSON.stringify(result, null, values.json ? undefined : 2));
    return;
  }
  if (values.refresh) throw Error("Use --refresh with acp registry");
  if (plugin === "plugins" && method === "import")
    throw new Error("Use plugins install id@marketplace to review the package");
  if (plugin === "secrets" && method === "submit")
    throw Error("Enter values only in the chat's secret form");
  if (plugin === "marketplace") {
    if (values.target)
      throw new Error("Marketplaces are managed locally without --target");
    using registry = new Registry(home);
    console.log(JSON.stringify(await registry.command(method, input), null, 2));
    return;
  }
  if (!(await file.exists()))
    throw new Error(`No local node '${id}'. Start it first or pass --node`);
  const client = createClient(await file.json());

  if (plugin === "push-notifications") {
    console.log(await notificationCommand(client.call, method, input, values));
    return;
  }

  if (limits) {
    console.log(
      await concurrencyCommand(client.call, positionals.slice(1), values),
    );
    return;
  }

  if (plugin === "devices" && (method === "qr" || method === "list")) {
    if (values.target) throw Error("Use --node to inspect a local computer");
    if (method === "qr" && (!input || !/^[a-z][a-z0-9-]{0,31}$/.test(input)))
      throw Error("Specify a phone ID");
    if (method === "list" && input !== undefined)
      throw Error("devices list does not accept a phone ID");
    if (method === "qr" && !values.json && !process.stdout.isTTY)
      throw Error("Use a private terminal to display a pairing code");
    const result = await client.call(plugin, method, input ?? null);
    if (method === "list" || values.json)
      console.log(JSON.stringify(result, null, values.json ? undefined : 2));
    else console.log(terminalQr(result, process.stdout.columns));
    return;
  }
  if (plugin === "provider") {
    const result = await providerCommand(client.call, method, input, values);
    console.log(JSON.stringify(result, null, values.json ? undefined : 2));
    return;
  }

  if (plugin === "rpc") {
    const response = await client.request(
      JSON.parse(method === "-" ? await Bun.stdin.text() : method),
    );
    if (response !== null) console.log(JSON.stringify(response));
    if (response && typeof response === "object" && "error" in response)
      process.exitCode = 1;
    return;
  }

  if (plugin === "plugins" && ["search", "info", "install"].includes(method)) {
    using registry = new Registry(home);
    const result = await pluginCommand(
      registry,
      client.call,
      method,
      search ? positionals.slice(2).join(" ") : input,
      values,
    );
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  let payload = null;
  if (plugin === "plugins" && method === "add") {
    if (!input || values.target)
      throw new Error("Supply a local plugin directory without --target");
    payload = await buildPackage(input);
  } else if (
    plugin === "plugins" &&
    ["enable", "disable", "uninstall"].includes(method)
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
