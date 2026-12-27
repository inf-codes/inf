import { isObject } from "@inf.codes/plugin-sdk/catalog";
import type { createClient, Json } from "@inf.codes/plugin-sdk/rpc";

export const notificationHelp = `inf.codes [--node <id>] [--target <id>] push-notifications <command> [--json]
  status                             Inspect channels and the latest push result
  configure <json | ->               Change only the supplied settings
  chat <id> [--level <level>]        Inspect or change a chat rule
  send --title <text> [--body <text>] [--chat <id>]
  test <desktop|web|mobile>          Send a test to an enabled channel
  list                               List devices on the local node
  add -                              Read device JSON from standard input
  remove <id>                        Disconnect a local push subscription

Levels are inherit, all, input-only and muted. Use --node for local device commands.`;

interface Options {
  target?: string;
  title?: string;
  body?: string;
  chat?: string;
  level?: string;
  json?: boolean;
}

export async function notificationCommand(
  call: ReturnType<typeof createClient>["call"],
  method: string,
  input: string | undefined,
  { target, title, body, chat, level, json }: Options,
  stdin = () => Bun.stdin.text(),
) {
  if (target && ["add", "remove", "list"].includes(method))
    throw Error("Use --node to manage local subscriptions");
  if (level !== undefined && method !== "chat")
    throw Error("Use --level with chat");
  const message = [title, body, chat].some((v) => v !== undefined);
  if (message && method !== "send") throw Error("Use message flags with send");

  let payload: Json = null;
  if (message) {
    if (!title?.trim() || input !== undefined)
      throw Error("Use send --title <text> [--body <text>] [--chat <id>]");
    payload = {
      title,
      ...(body !== undefined && { body }),
      ...(chat && { chatId: chat }),
    };
  } else if (method === "add" && input !== "-") {
    throw Error("Read the token from standard input with add -");
  } else if (input === "-" || input?.trimStart().startsWith("{")) {
    if (level !== undefined) throw Error(notificationHelp);
    try {
      payload = JSON.parse(input === "-" ? await stdin() : input);
    } catch {
      // A parser exception can contain part of the private input.
      throw Error("Expected JSON input");
    }
  } else if (method === "chat" && input) {
    payload = { chatId: input, ...(level !== undefined && { level }) };
  } else if (
    method === "test" &&
    input &&
    ["desktop", "web", "mobile"].includes(input)
  ) {
    payload = { channel: input };
  } else if (method === "remove" && input) {
    payload = { id: input };
  } else if (!["list", "status"].includes(method) || input !== undefined) {
    throw Error(notificationHelp);
  }
  const result = await call("push-notifications", method, payload, target);
  if (method === "send" || method === "test") {
    if (
      !isObject(result) ||
      !Array.isArray(result.channels) ||
      !result.channels.length
    )
      throw Error(
        "No channel accepted the notification. Check settings and registered phones.",
      );
    if (!json) return `Accepted by ${result.channels.join(", ")}`;
  }
  return JSON.stringify(result, null, json ? undefined : 2);
}
