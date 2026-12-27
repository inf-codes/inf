import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { createClient, Json } from "@inf.codes/plugin-sdk/rpc";

export const secretHelp = [
  'secret request NAME [NAME ...] --write-env .env.local [--purpose "Why"]',
  '  [--describe NAME "Description"]... [--chat-id ID]',
  "Request credentials in a masked form. Never pass values to the command.",
  "Outside an agent turn, provide --chat-id. Paths stay inside the chat workspace.",
].join("\n");

const identifier = /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/;
const text = { type: "string" } as const;

function argumentsFor(args: string[]) {
  const tokens: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--describe" && identifier.test(args[i + 1] ?? "")) {
      const key = args[++i];
      const label = args[++i];
      if (!label || label.startsWith("--")) throw Error(secretHelp);
      tokens.push(`--describe=${key}=${label}`);
    } else {
      tokens.push(arg);
    }
  }

  try {
    return parseArgs({
      args: tokens,
      allowPositionals: true,
      options: {
        "write-env": text,
        "chat-id": text,
        purpose: text,
        describe: { type: "string", multiple: true },
        json: { type: "boolean" },
      },
    });
  } catch {
    // An invalid flag can itself be an accidentally pasted credential.
    throw Error(secretHelp);
  }
}

export function parseSecret(args: string[], chat?: string, turnId?: string) {
  const { positionals, values } = argumentsFor(args);
  const [method, ...names] = positionals;
  const chatId = chat ?? values["chat-id"];
  const file = values["write-env"]?.trim();
  const purpose = values.purpose?.trim();
  if (
    method !== "request" ||
    !chatId ||
    (chat && (values["chat-id"] !== undefined || !turnId)) ||
    !file ||
    purpose === "" ||
    !names.length ||
    names.length > 16 ||
    !names.every((name) => identifier.test(name)) ||
    new Set(names).size !== names.length
  ) {
    throw Error(secretHelp);
  }
  const descriptions = new Map<string, string>();
  for (const pair of values.describe ?? []) {
    const split = pair.indexOf("=");
    const name = pair.slice(0, split);
    const description = pair.slice(split + 1).trim();
    if (
      split < 1 ||
      !description ||
      !names.includes(name) ||
      descriptions.has(name)
    ) {
      throw Error("Provide one --describe NAME TEXT per requested variable.");
    }
    descriptions.set(name, description);
  }
  return {
    chatId,
    names,
    writeEnv: chat ? resolve(file) : file,
    describe: Object.fromEntries(descriptions),
    ...(purpose && { purpose }),
    ...(chat && turnId && { turnId }),
  };
}

type Call = ReturnType<typeof createClient>["call"];

export async function runSecret(
  call: Call,
  input: ReturnType<typeof parseSecret>,
  target?: string,
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  try {
    return await requestSecrets(call, input, target, controller.signal);
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}

export async function requestSecrets(
  call: Call,
  input: ReturnType<typeof parseSecret>,
  target?: string,
  signal?: AbortSignal,
): Promise<Json> {
  const { chatId, names } = input;
  signal?.throwIfAborted();
  const opened = await call("secrets", "request", input, target);
  if (isObject(opened) && opened.status === "ambiguous") {
    throw Error(
      "Resolve duplicate assignments or multiline quotes before requesting secrets.",
    );
  }
  if (
    !isObject(opened) ||
    typeof opened.requestId !== "string" ||
    !opened.requestId
  )
    throw Error("Invalid secret request");
  const ticket = { chatId, requestId: opened.requestId };
  // Only short read requests may repeat. Never replay a form submission or
  // open a second form if the result of a network operation is unknown.
  for (;;) {
    if (signal?.aborted) {
      await call("secrets", "cancel", ticket, target).catch(() => {});
      throw Error("Secret request cancelled");
    }
    const reply = await call("secrets", "status", ticket, target);
    if (!isObject(reply)) throw Error("Invalid secret response");
    switch (reply.status) {
      case "pending":
        await Bun.sleep(750);
        continue;
      case "cancelled":
        throw Error("Secret request cancelled");
      case "conflict":
        throw Error(
          "The requested dotenv assignments changed. Request them again.",
        );
      case "written": {
        const result = reply.result;
        if (!isObject(result)) throw Error("Invalid secret receipt");
        const { path, added, updated, unchanged } = result;
        if (
          typeof path !== "string" ||
          !path ||
          !Array.isArray(result.names) ||
          result.names.length !== names.length ||
          !result.names.every((name, i) => name === names[i]) ||
          typeof added !== "number" ||
          typeof updated !== "number" ||
          typeof unchanged !== "number" ||
          ![added, updated, unchanged].every(
            (n) => Number.isSafeInteger(n) && n >= 0,
          ) ||
          added + updated + unchanged !== names.length
        )
          throw Error("Invalid secret receipt");
        return { path, names, added, updated, unchanged };
      }
      default:
        throw Error("Could not write the dotenv file");
    }
  }
}
