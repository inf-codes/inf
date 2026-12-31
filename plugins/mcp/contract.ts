export type Settings = { allowWrite: boolean; revision: number };
export type Search = { query?: string; limit?: number; includeWrite?: boolean };
type Read =
  | {
      command: "chats.list";
      workspaceId?: string;
      query?: string;
      archived?: boolean;
      offset?: number;
      limit?: number;
    }
  | { command: "chats.overview"; chatId: string }
  | {
      command: "messages.page";
      chatId: string;
      beforeTurnId?: string;
      limit?: number;
    };
type Write =
  | {
      command: "turns.start";
      chatId: string;
      text: string;
      operationId: string;
    }
  | ({
      command: "turns.respond";
      chatId: string;
      turnId: string;
      interactionId: string;
    } & (
      | { answer: string; answers?: never }
      | { answers: Record<string, string[]>; answer?: never }
    ));
export type ToolCall =
  | { method: "search"; params: Search }
  | { method: "read"; params: Read }
  | { method: "run"; params: Write };
export type Tool = ToolCall["method"];
type Args = Record<string, unknown>;

// The protocol adapter and the QuickJS server each validate the entire call.
// Core also checks the flat RPC schemas in plugin.json before dispatch.
const commands = [
  {
    command: "chats.list",
    tool: "read",
    description:
      "Find recent chats by title or ID and see the latest turn status. Active chats by default. Page with nextOffset.",
    required: [],
    optional: ["query", "workspaceId", "archived", "offset", "limit"],
  },
  {
    command: "chats.overview",
    tool: "read",
    description:
      "Inspect one chat, its selected provider, latest turn and any pending question or form.",
    required: ["chatId"],
    optional: [],
  },
  {
    command: "messages.page",
    tool: "read",
    description:
      "Read a chat's recent message history in chronological order. Use nextBeforeTurnId as beforeTurnId for older turns.",
    required: ["chatId"],
    optional: ["beforeTurnId", "limit"],
  },
  {
    command: "turns.start",
    tool: "run",
    description:
      "Send a message to the selected provider in an existing chat. Starts a model turn and may cost money. Use a unique operationId per message.",
    required: ["chatId", "text", "operationId"],
    optional: [],
  },
  {
    command: "turns.respond",
    tool: "run",
    description:
      "Answer a pending question with answer (text) or answers (form values by question ID). Review permission requests in Inf.",
    required: ["chatId", "turnId", "interactionId"],
    optional: ["answer", "answers"],
  },
] satisfies {
  command: Read["command"] | Write["command"];
  tool: "read" | "run";
  description: string;
  required: string[];
  optional: string[];
}[];

export function search(input: Search, writable: boolean) {
  const terms = (input.query ?? "")
    .toLowerCase()
    .split(/[\s.]+/u)
    .filter(Boolean);
  return commands
    .filter((entry) => writable || entry.tool === "read")
    .map((entry) => {
      const body = JSON.stringify(entry).toLowerCase();
      const score = terms.reduce(
        (n, term) =>
          n + (entry.command.includes(term) ? 3 : body.includes(term) ? 1 : 0),
        0,
      );
      return { entry, score };
    })
    .filter(({ score }) => !terms.length || score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, input.limit ?? 20)
    .map(({ entry }) => entry);
}

export function object(value: unknown): value is Args {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function content(value: unknown, max: number) {
  return (
    typeof value === "string" &&
    value.trim() &&
    value.length <= max &&
    !/\p{Cc}/u.test(value.replace(/[\n\r\t]/g, ""))
  );
}

function validateFields(args: Args, allowed: string[]) {
  for (const [key, value] of Object.entries(args)) {
    check(allowed.includes(key), "Unexpected argument for this command.");
    switch (key) {
      case "command":
        break;
      case "query":
        check(
          typeof value === "string" && value.length <= 240,
          "Invalid query.",
        );
        break;
      case "archived":
      case "includeWrite":
        check(typeof value === "boolean", "Expected a boolean.");
        break;
      case "limit":
        check(
          typeof value === "number" &&
            Number.isInteger(value) &&
            value >= 1 &&
            value <= 20,
          "Choose a limit from 1 to 20.",
        );
        break;
      case "offset":
        check(
          typeof value === "number" &&
            Number.isSafeInteger(value) &&
            value >= 0,
          "Invalid offset.",
        );
        break;
      case "answer":
      case "text":
        check(
          content(value, 8192),
          "Provide nonempty text up to 8192 characters.",
        );
        break;
      case "answers":
        check(
          object(value) &&
            Object.keys(value).length <= 10 &&
            JSON.stringify(value).length <= 32768,
          "Expected a form response.",
        );
        for (const [id, values] of Object.entries(value)) {
          check(
            content(id, 256) &&
              !["__proto__", "constructor", "prototype"].includes(id) &&
              Array.isArray(values) &&
              values.length <= 5 &&
              values.every((v) => content(v, 4096)),
            "Invalid form answers.",
          );
        }
        break;
      default:
        check(
          typeof value === "string" &&
            value.length <= (key === "operationId" ? 128 : 256) &&
            /^[a-zA-Z0-9._:-]+$/.test(value),
          "Invalid ID.",
        );
    }
  }
}

export function parseCall(method: Tool, params: unknown): ToolCall {
  check(object(params), "Expected an arguments object.");
  if (method === "search") {
    validateFields(params, ["query", "limit", "includeWrite"]);
  } else {
    const entry = commands.find(
      (c) => c.tool === method && c.command === params.command,
    );
    check(
      entry,
      "Unknown command for this tool. Use search to find a command.",
    );
    validateFields(params, ["command", ...entry.required, ...entry.optional]);
    for (const key of entry.required)
      check(Object.hasOwn(params, key), `Missing ${key}.`);
    if (params.command === "turns.respond")
      check(
        Object.hasOwn(params, "answer") !== Object.hasOwn(params, "answers"),
        "Provide either answer or answers.",
      );
    if (params.command === "turns.start")
      check(
        !/(?:^|\s)\$[^\s:]+:/u.test(String(params.text)),
        "Select plugin skills directly in Inf.",
      );
  }
  return { method, params } as ToolCall;
}
