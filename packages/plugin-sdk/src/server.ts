/** Public server entry point. The worker supplies only this JSON bridge. */
declare function __infCall(method: string, params: string): string;

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export type Input = Record<string, unknown>;
export type Project = { id: string; name: string; path: string };
export type Workspace = {
  id: string;
  projectId: string;
  nodeId: string;
  path: string;
};
export type Chat = {
  id: string;
  workspaceId: string;
  title: string;
  revision: number;
};
export type Message = {
  id: string;
  chatId: string;
  turnId: string;
  role: "user" | "assistant";
  text: string;
};
export type Turn = {
  id: string;
  chatId: string;
  providerId: string;
  executionNodeId: string;
  status:
    | "running"
    | "waiting_for_input"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  question: string | null;
  interactionId: string | null;
  error: string | null;
};
export type TurnRequest = {
  chatId: string;
  providerId: string;
  text: string;
  operationId: string;
};
export type ProviderRequest = Omit<TurnRequest, "operationId"> & {
  turnId: string;
};
export type ProviderResult =
  | { status: "running" | "completed" }
  | { status: "waiting_for_input"; question: string };
export type Provider = {
  run(input: ProviderRequest): ProviderResult | Promise<ProviderResult>;
  respond(
    input: ProviderRequest & { answer: string },
  ): ProviderResult | Promise<ProviderResult>;
};
export type ValueKey = { key: string } & (
  | { scope: "profile" }
  | { scope: "chat" | "workspace" | "project"; id: string }
);
export type StoredValue = { value: Json; revision: number };
export type SqlValue = string | number | null;
export type Row = Record<string, SqlValue>;
export type Statement = { sql: string; params?: SqlValue[] };
export type RunResult = { changes: number; lastInsertRowid: number };
export type Migration = { version: number; sql: string[] };

export class PluginError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function text(input: Input, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new PluginError(
      "invalid_params",
      `Expected non-empty string '${key}'`,
    );
  }
  return value;
}

export function integer(input: Input, key: string): number {
  const value = input[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new PluginError(
      "invalid_params",
      `Expected non-negative integer '${key}'`,
    );
  }
  return value;
}

async function call<T>(method: string, params: object): Promise<T> {
  const reply = JSON.parse(__infCall(method, JSON.stringify(params)));
  if (!reply.ok) {
    throw new PluginError(reply.error.code, reply.error.message);
  }
  return reply.value;
}

function providerRequest(input: Input): ProviderRequest {
  return {
    turnId: text(input, "turnId"),
    chatId: text(input, "chatId"),
    providerId: text(input, "providerId"),
    text: text(input, "text"),
  };
}

type Handler = (params: Input) => unknown;

function createContext(handle: (method: string, handler: Handler) => void) {
  return {
    projects: {
      create: (input: { path: string; name?: string }) =>
        call<Project>("projects.create", input),
    },
    workspaces: {
      attach: (input: { projectId: string; path: string }) =>
        call<Workspace>("workspaces.attach", input),
    },
    chats: {
      create: (input: { workspaceId: string; title?: string }) =>
        call<Chat>("chats.create", input),
      get: (input: { chatId: string }) => call<Chat>("chats.get", input),
      list: (input: { workspaceId?: string } = {}) =>
        call<Chat[]>("chats.list", input),
      rename: (input: {
        chatId: string;
        title: string;
        expectedRevision: number;
      }) => call<Chat>("chats.rename", input),
    },
    messages: {
      list: (input: { chatId: string }) =>
        call<Message[]>("messages.list", input),
    },
    turns: {
      start: (input: TurnRequest) => call<Turn>("turns.start", input),
      get: (input: { turnId: string }) => call<Turn>("turns.get", input),
      cancel: (input: { turnId: string }) => call<Turn>("turns.cancel", input),
      respond: (input: {
        turnId: string;
        interactionId: string;
        answer: string;
      }) => call<Turn>("turns.respond", input),
    },
    providers: {
      register(provider: Provider) {
        handle("provider.run", (input) => provider.run(providerRequest(input)));
        handle("provider.respond", (input) =>
          provider.respond({
            ...providerRequest(input),
            answer: text(input, "answer"),
          }),
        );
      },
    },
    turn: {
      delta: (input: { text: string }) => call<unknown>("turn.delta", input),
    },
    db: {
      run: ({ sql, params = [] }: Statement) =>
        call<RunResult>("db.run", { sql, params }),
      get: <T extends Row = Row>({ sql, params = [] }: Statement) =>
        call<T | null>("db.get", { sql, params }),
      all: <T extends Row = Row>({ sql, params = [] }: Statement) =>
        call<T[]>("db.all", { sql, params }),
      batch: ({ statements }: { statements: Statement[] }) =>
        call<RunResult[]>("db.batch", {
          statements: statements.map(({ sql, params = [] }) => ({
            sql,
            params,
          })),
        }),
    },
    values: {
      get: (input: ValueKey) => call<StoredValue | null>("values.get", input),
      set: (input: ValueKey & { value: Json; expectedRevision?: number }) =>
        call<StoredValue>("values.set", input),
    },
    rpc: {
      handle,
      call: <T = Json>(input: {
        plugin: string;
        method: string;
        params: Input;
      }) => call<T>("rpc.call", input),
    },
  };
}

export type PluginContext = ReturnType<typeof createContext>;

/** Registration is local to this invocation. Persistent state belongs in db or values. */
export function definePlugin(
  setup: (ctx: PluginContext) => void | Promise<void>,
) {
  return async (method: string, params: Input) => {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      throw new PluginError("invalid_params", "Expected an object");
    }
    const handlers = new Map<string, Handler>();
    await setup(
      createContext((name, handler) => {
        if (handlers.has(name)) throw new PluginError("duplicate_method", name);
        handlers.set(name, handler);
      }),
    );
    const handler = handlers.get(method);
    if (!handler) throw new PluginError("method_not_found", method);
    return handler(params);
  };
}
