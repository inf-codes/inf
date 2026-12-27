import { parseArgs } from "node:util";
import type { Json } from "@inf.codes/plugin-sdk/rpc";

export const memoryHelp = [
  "memory catalog|list [--scope all|project|global] [--limit N] [--offset N]",
  "memory search <words...> [--scope all|project|global] [--limit N] [--offset N]",
  "memory get <id-or-name> [--scope all|project|global]",
  "memory add --scope project|global --name <slug> --summary <text> --details <text> --reason <why>",
  "memory update <id> --expected-version N --reason <why> [fields...]",
  "memory forget <id> --expected-version N --reason <why>",
  "memory history <id> [--limit N] [--offset N]",
  "Fields: --summary, --details, --kind, --importance 0..100, --tag <tag> (repeatable), --pinned [true|false]",
  "Outside a chat, pass --chat-id <id> or --project-id <id> for project memory. Output is JSON.",
].join("\n");

const text = { type: "string" } as const;
const tags = { type: "string", multiple: true } as const;
const fields = ["summary", "details", "kind", "importance", "tag", "pinned"];
const pages = ["limit", "offset"];
const changes = ["expected-version", "reason"];

function integer(
  value: string,
  key: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
) {
  const number = Number(value);
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(number) ||
    number < min ||
    number > max
  )
    throw Error(`Invalid --${key}`);
  return number;
}

export function parseMemory(args: string[], chatId?: string) {
  const aliases = new Map([
    ["--title", "--name"],
    ["--body", "--details"],
    ["--content", "--details"],
    ["--text", "--details"],
    ["--type", "--kind"],
    ["--tags", "--tag"],
  ]);
  const { positionals, values } = parseArgs({
    args: args.map((arg, index) => {
      if (arg === "--pinned" && !["true", "false"].includes(args[index + 1]))
        return "--pinned=true";
      return aliases.get(arg) ?? arg;
    }),
    allowPositionals: true,
    options: {
      "chat-id": text,
      "project-id": text,
      "expected-version": text,
      scope: text,
      name: text,
      summary: text,
      details: text,
      kind: text,
      importance: text,
      tag: tags,
      pinned: text,
      reason: text,
      limit: text,
      offset: text,
      json: { type: "boolean" },
    },
  });
  const [command, ...input] = positionals;
  const method = command === "list" ? "catalog" : command;
  const allowed = new Map([
    ["catalog", ["scope", ...pages]],
    ["search", ["scope", ...pages]],
    ["get", ["scope"]],
    ["add", ["scope", "name", "reason", ...fields]],
    ["update", [...changes, ...fields]],
    ["forget", changes],
    ["history", pages],
  ]).get(method);
  if (!allowed) throw Error(memoryHelp);
  const scope = values.scope;
  const payload: Record<string, Json> = {};
  if (
    (chatId && ("chat-id" in values || "project-id" in values)) ||
    ("chat-id" in values && "project-id" in values)
  )
    throw Error("Use one chat or project context");
  const chat = chatId ?? values["chat-id"];
  if (chat !== undefined) payload.chatId = chat;
  if (values["project-id"] !== undefined)
    payload.projectId = values["project-id"];
  if (method === "search") {
    if (!input.join(" ").trim()) throw Error("Missing search words");
    payload.query = input.join(" ");
  } else if (["get", "update", "forget", "history"].includes(method)) {
    if (input.length !== 1 || !input[0]) throw Error("Provide one memory ID");
    payload.id = input[0];
  } else if (input.length) throw Error("Use --details for memory text");

  const required =
    method === "add"
      ? ["scope", "name", "summary", "details", "reason"]
      : method === "update" || method === "forget"
        ? changes
        : [];
  const missing = required.filter((key) => !Object.hasOwn(values, key));
  if (missing.length)
    throw Error(`Missing ${missing.map((key) => `--${key}`).join(", ")}`);
  if (method === "update" && !fields.some((key) => Object.hasOwn(values, key)))
    throw Error("Provide a field to update");
  if (
    scope !== undefined &&
    (!["project", "global", "all"].includes(scope) ||
      (method === "add" && scope === "all"))
  )
    throw Error("Invalid --scope");
  if (scope === "project" && !payload.chatId && !payload.projectId)
    throw Error("Project memory requires --chat-id or --project-id");

  for (const [key, value] of Object.entries(values)) {
    if (key === "json" || key === "chat-id" || key === "project-id") continue;
    if (!allowed.includes(key)) throw Error(`Unexpected --${key}`);
    if (Array.isArray(value)) {
      payload.tags = value
        .flatMap((tag) => tag.split(","))
        .map((s) => s.trim())
        .filter(Boolean);
      continue;
    }
    if (typeof value !== "string") continue;
    switch (key) {
      case "expected-version":
        payload.expectedVersion = integer(value, key, 1);
        break;
      case "limit":
        payload.limit = integer(value, key, 1, 100);
        break;
      case "offset":
      case "importance":
        payload[key] = integer(
          value,
          key,
          0,
          key === "offset" ? 0xffffffff : 100,
        );
        break;
      case "pinned":
        if (value !== "true" && value !== "false")
          throw Error("Invalid --pinned");
        payload.pinned = value === "true";
        break;
      default:
        payload[key] = value;
    }
  }
  return { method, payload };
}
