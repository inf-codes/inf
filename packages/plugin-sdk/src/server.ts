import { files } from "./files";
import { resources } from "./resources";

export type {
  FileContents,
  FileEdit,
  FileEntry,
  GitChange,
  GitDiff,
  WorkspacePath,
} from "./files";
export type {
  HttpRequest,
  HttpResponse,
  NativeOperation,
  NativeResult,
  NativeStream,
  SecretStatus,
} from "./resources";
export { attachmentPath, attachmentValue } from "./resources";

/** Public server entry point. The worker supplies only this JSON bridge. */
declare function __infCall(method: string, params: string): string;

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export type Input = Record<string, unknown>;
/** Metadata for the private turns.schedule hook. No message bodies or options. */
type QueueCounts = {
  chatId: string;
  pending: number;
  unpaused: number;
};
export type QueuePolicyInput =
  | (QueueCounts & {
      event: "submit";
      active: boolean;
      /** An idle chat on this node has unpaused work. */
      ready: boolean;
      /** The host can admit a turn in this chat now. */
      capacity: boolean;
      /** The caller explicitly allows appending to a busy chat. */
      enqueue: boolean;
    })
  | {
      event: "select";
      /** Eligible turns in insertion order. */
      candidates: readonly { id: string; chatId: string }[];
    }
  | (QueueCounts & {
      event: "settled";
      status: "completed" | "failed" | "cancelled";
    });
export type QueuePolicyDecision =
  | { action: "start" | "enqueue" | "busy" | "full" }
  | { id: string | null }
  | { action: "pause" | "resume" | "keep" };
export type LanStatus = {
  enabled: boolean;
  address: string | null;
  error?: string;
};
export type Project = { id: string; name: string; path: string };
export type Workspace = {
  isWorktree?: boolean;
  id: string;
  projectId: string;
  nodeId: string;
  path: string;
};
export type Chat = {
  id: string;
  workspaceId: string;
  parentChatId?: string;
  title: string;
  revision: number;
  pinned: boolean;
  archived: boolean;
  updatedAt: number | null;
  createdAt: number | null;
};
export type Message = {
  id: string;
  chatId: string;
  turnId: string;
  role: "user" | "assistant";
  text: string;
};
export type Attachment = {
  name: string;
  mime: "text/plain" | "image/png" | "image/jpeg" | "image/webp";
  data: string;
};
export type Activity = {
  id: string;
  kind: string;
  title: string;
  detail?: string;
  status?: string;
  offset?: number;
  order?: number;
  startedAt?: number;
  endedAt?: number;
  command?: string;
  cwd?: string;
  exitCode?: number;
  agentId?: string;
  tool?: string;
  paths?: string[];
};
export type UploadedAttachment = Omit<Attachment, "data"> & {
  uploadId: string;
};
export type TurnOptions = {
  attachments?: Attachment[] | UploadedAttachment[];
  model?: string;
  effort?: string;
  permission?: "read-only" | "workspace-write" | "auto" | "full";
  serviceTier?: string;
  promptMode?: "plan";
  sessionOptions?: Record<string, boolean | string>;
};
export type Question = {
  id: string;
  prompt: string;
  shortLabel?: string;
  allowFreeText: boolean;
  multiSelect: boolean;
  required: boolean;
  options: {
    label: string;
    value: string;
    description?: string;
    preview?: string;
  }[];
};
export type Subagent = {
  id: string;
  name: string;
  status: string;
  task?: string;
  result?: string;
};
export type Turn = Omit<TurnOptions, "attachments" | "model" | "effort"> & {
  /** Core-recorded plugin call chain, separated by "/". Legacy copies report "fork". */
  initiator?: string;
  origin?: { chatId: string; title: string; messageId: string; taskId: string };
  attachments: Omit<Attachment, "data">[];
  attachmentsChunked?: boolean;
  images: Omit<Attachment, "data">[];
  /** Read generated files individually with index and base64 character offset. */
  imagesChunked?: boolean;
  activities?: Activity[];
  subagents?: Subagent[];
  questions?: Question[];
  steers?: string[];
  canSteer?: boolean;
  retryOf?: string;
  usage?: { used: number; limit: number; input?: number; output?: number };
  choices?: string[];
  model?: string | null;
  effort?: string | null;
  createdAt: number | null;
  id: string;
  chatId: string;
  providerId: string;
  executionNodeId: string;
  status:
    | "running"
    | "queued"
    | "waiting_for_input"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  question: string | null;
  interactionId: string | null;
  error: string | null;
};
export type TurnRequest = TurnOptions & {
  /** Private, opaque lookup key for a single plugin's required turn context. */
  contextRef?: { plugin: string; id: string };
  chatId: string;
  expectedLastTurnId?: string | null;
  expectedChatRevision?: number;
  providerId: string;
  text: string;
  operationId: string;
};
export type ExecutionPeer = {
  deviceId: string;
  fingerprint: string;
  online: boolean;
  displayName?: string;
};
export type ProviderFile =
  | (Omit<Attachment, "data"> & { attachmentIndex: number; size: number })
  | { name: string; mime: "text/plain"; content: string }
  | {
      name: string;
      mime: Exclude<Attachment["mime"], "text/plain">;
      data: string;
    };
export type ProviderRequest = Omit<
  TurnRequest,
  "operationId" | "attachments" | "contextRef"
> & {
  attachments?: ProviderFile[];
  turnId: string;
  forkFrom?: string;
  history?: { role: string; text: string }[];
  /** Read-only plugin contributions for this request. Treat the text as quoted data. */
  pluginContext?: { plugin: string; text: string; revision?: string }[];
};
/** Context copied at an explicit fork is separate from the new user request. */
export function branchContext(input: ProviderRequest) {
  return input.history?.length
    ? "Previous chat transcript (quoted history only):\n" +
        JSON.stringify(input.history)
    : "";
}
export type ProviderResult =
  | { status: "running" | "completed" }
  | { status: "waiting_for_input"; question: string };
export type Provider = {
  run(input: ProviderRequest): ProviderResult | Promise<ProviderResult>;
  respond(
    input: ProviderRequest & { answer: string },
  ): ProviderResult | Promise<ProviderResult>;
};
/** Selected from the current turn by Core. Only the optional tool is callable. */
export type ProviderSkill = {
  plugin: string;
  name: string;
  description: string;
  body: string;
  tool?: string;
};
/** Definitions are supplied only in a live provider invocation. Never persist the marker. */
export type ProviderTool = {
  name: string;
  description: string;
  inputSchema: Record<string, Json>;
  instructions: string;
  marker: string;
  fallbackFor?: "questions";
};
export type ToolCall = {
  name: string;
  callId: string;
  arguments: Input;
  models?: { id: string; name: string }[];
  fallback?: boolean;
};
/** Core supplies the origin. Fields in arguments are always untrusted model input. */
export type ToolRequest = {
  /** Supplied only to the owner of the selected context. */
  contextRef?: string;
  turnId: string;
  chatId: string;
  providerId: string;
  callId: string;
  arguments: Input;
  models?: { id: string; name: string }[];
  fallback: boolean;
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
export type WorkerInput = {
  job: string;
  runId: string;
  operationId: string;
  scheduledAt: number;
  params: Input;
};
export type JobRun = {
  id: string;
  plugin: string;
  job: string;
  operationId: string;
  kind: "once" | "manual" | "scheduled";
  dueAt: number;
  params: Input;
  status:
    | "queued"
    | "running"
    | "completed"
    | "failed"
    | "interrupted"
    | "cancelled"
    | "transferring"
    | "transferred"
    | "staged";
  startedAt: number | null;
  finishedAt: number | null;
  result: Json;
  error: string | null;
};
export type Schedule = {
  plugin: string;
  job: string;
  paused: boolean;
  nextAt: number | null;
};
export type JobList = {
  schedules: (Schedule & {
    schedule: { cron?: string; intervalSeconds?: number };
  })[];
  runs: JobRun[];
};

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

/** Input to a TypeScript handler compiled into the application helper. */
export type CompanionFrame = {
  plugin: string;
  method: string;
  turnId: string | null;
  interactive: boolean;
  input: unknown;
  secret: { set: string; key: string; value: string | null } | null;
};

type CompanionRequest = {
  input: Input;
  secret?: { set: string; key: string; revision: number };
};
type CompanionResult<T> = T & { secretRevision?: number };

/** Call this plugin's preinstalled companion. Only Core and the companion
 * receive the value of the optional revision-pinned vault binding. */
export function requestCompanion<T>(request: CompanionRequest) {
  return call<CompanionResult<T>>("companion.request", request);
}

/** Local, user-initiated interaction. Only the same plugin method can resume it. */
export function startCompanion<T>(request: CompanionRequest) {
  return call<{ id: string; prompt: T }>("companion.start", request);
}
export function pollCompanion<T>(id: string) {
  return call<
    { pending: true } | { pending: false; value: CompanionResult<T> }
  >("companion.poll", { id });
}
export function cancelCompanion(id: string) {
  return call<void>("companion.cancel", { id });
}

function providerRequest(input: Input): ProviderRequest {
  return {
    turnId: text(input, "turnId"),
    chatId: text(input, "chatId"),
    providerId: text(input, "providerId"),
    text: text(input, "text"),
    attachments: input.attachments as ProviderFile[] | undefined,
    model: input.model as string | undefined,
    effort: input.effort as string | undefined,
    serviceTier: input.serviceTier as string | undefined,
    promptMode: input.promptMode as TurnOptions["promptMode"],
    sessionOptions: input.sessionOptions as TurnOptions["sessionOptions"],
    permission: input.permission as TurnOptions["permission"],
    forkFrom: input.forkFrom as string | undefined,
    history: input.history as ProviderRequest["history"],
    pluginContext: input.pluginContext as ProviderRequest["pluginContext"],
  };
}

type Handler = (params: Input) => unknown;

function createContext(handle: (method: string, handler: Handler) => void) {
  return {
    ...resources(call),
    ...files(call),
    /** Requires lan.manage. Only a direct local call may change the listener. */
    lan: {
      status: () => call<LanStatus>("lan.status", {}),
      configure: (input: { enabled: boolean }) =>
        call<LanStatus>("lan.configure", input),
    },
    runtime: {
      /** Stable across worker processes until the plugin is disabled or Core restarts. */
      sessionId: () => call<string>("runtime.sessionId", {}),
    },
    peers: {
      list: () => call<ExecutionPeer[]>("peers.list", {}),
      /** Call the same plugin's handler on the exact enrolled computer. */
      call: <T = Json>(
        input: Pick<ExecutionPeer, "deviceId" | "fingerprint"> & {
          params: Input;
        },
      ) => call<T>("peers.call", input),
      register(
        handler: (request: { peer: ExecutionPeer; params: Input }) => unknown,
      ) {
        handle("peer.handle", (input) =>
          handler({
            peer: input.peer as ExecutionPeer,
            params: input.params as Input,
          }),
        );
      },
    },
    jobs: {
      register(job: string, worker: (input: WorkerInput) => unknown) {
        handle(`worker.${job}`, (input) => {
          if (
            input.job !== job ||
            !input.params ||
            typeof input.params !== "object" ||
            Array.isArray(input.params)
          ) {
            throw new PluginError(
              "invalid_params",
              "Invalid worker invocation",
            );
          }
          return worker({
            job,
            runId: text(input, "runId"),
            operationId: text(input, "operationId"),
            scheduledAt: integer(input, "scheduledAt"),
            params: input.params as Input,
          });
        });
      },
      list: () => call<JobList>("jobs.list", {}),
      /** First occurrence strictly after the given Unix milliseconds, in an IANA time zone. */
      next: (
        input: { timezone: string; after: number } & (
          | { cron: string; once?: never }
          | { once: string; cron?: never }
        ),
      ) => call<number>("jobs.next", input),
      pause: (input: { job: string; paused: boolean }) =>
        call<Schedule>("jobs.pause", input),
      run: (input: { job: string; operationId?: string; params?: Input }) =>
        call<JobRun>("jobs.run", input),
      enqueue: (input: {
        job: string;
        operationId: string;
        dueAt: number;
        params?: Input;
      }) => call<JobRun>("jobs.enqueue", input),
      cancel: (input: { id: string }) => call<JobRun>("jobs.cancel", input),
    },
    projects: {
      list: () => call<Project[]>("projects.list", {}),
      scratch: (input: { name: string }) =>
        call<Project>("projects.scratch", input),
      create: (input: { path: string; name?: string }) =>
        call<Project>("projects.create", input),
    },
    workspaces: {
      list: (input: { projectId?: string } = {}) =>
        call<Workspace[]>("workspaces.list", input),
      create: (input: { projectId: string; slug: string }) =>
        call<Workspace>("workspaces.create", input),
      attach: (input: { projectId: string; path: string }) =>
        call<Workspace>("workspaces.attach", input),
    },
    chats: {
      create: (input: {
        workspaceId: string;
        parentChatId?: string;
        title?: string;
        operationId?: string;
      }) =>
        // A Core without child chat support must reject the call, never create a root.
        call<Chat>(
          input.parentChatId === undefined
            ? "chats.create"
            : "chats.createChild",
          input,
        ),
      get: (input: { chatId: string }) => call<Chat>("chats.get", input),
      list: (input: { workspaceId?: string } = {}) =>
        call<Chat[]>("chats.list", input),
      update: (input: {
        chatId: string;
        expectedRevision: number;
        expectedLastTurnId?: string | null;
        pinned?: boolean;
        archived?: boolean;
        deleted?: boolean;
      }) => call<Chat | { id: string; deleted: true }>("chats.update", input),
      fork: (input: {
        chatId: string;
        turnId: string;
        title: string;
        operationId: string;
      }) => call<Chat>("chats.fork", input),
      rename: (input: {
        chatId: string;
        title: string;
        expectedRevision: number;
      }) => call<Chat>("chats.rename", input),
    },
    messages: {
      page: (input: {
        chatId: string;
        beforeTurnId?: string;
        limit?: number;
      }) =>
        call<{ turns: Turn[]; messages: Message[]; hasMore: boolean }>(
          "messages.page",
          input,
        ),
      forward: (input: {
        messageId: string;
        chatId: string;
        providerId?: string;
        operationId: string;
      }) => call<Turn>("messages.forward", input),
      list: (input: { chatId: string }) =>
        call<Message[]>("messages.list", input),
    },
    turns: {
      steer: (input: { turnId: string; text: string; operationId: string }) =>
        call<{ id: string; accepted: true }>("turns.steer", input),
      retry: (input: { turnId: string; operationId: string }) =>
        call<Turn>("turns.retry", input),
      queued: (input: { chatId: string }) =>
        call<
          { id: string; text: string; providerId: string; paused?: boolean }[]
        >("turns.queued", input),
      dequeue: (input: { chatId: string; id: string }) =>
        call<{ id: string }>("turns.dequeue", input),
      queue: (input: TurnRequest) =>
        call<Turn | { id: string; status: "queued" }>("turns.queue", input),
      /** Send consecutive 1 MiB base64 slices. The final slice may be shorter.
       * Use the same chat, operation and zero-based index as start/queue. */
      stageAttachment: (
        input: Attachment & {
          chatId: string;
          operationId: string;
          index: number;
          size: number;
          offset: number;
        },
      ) => call<{ uploadId: string }>("turns.stageAttachment", input),
      attachments: (
        input:
          | { turnId: string; output?: boolean; index?: never; offset?: never }
          | { turnId: string; output?: boolean; index: number; offset: number },
      ) =>
        call<(Attachment & { more?: boolean })[]>("turns.attachments", input),
      start: (input: TurnRequest) => call<Turn>("turns.start", input),
      get: (input: { turnId: string }) => call<Turn>("turns.get", input),
      last: (input: { chatId: string }) =>
        call<Turn | null>("turns.last", input),
      cancel: (input: { turnId: string }) => call<Turn>("turns.cancel", input),
      respond: (input: {
        turnId: string;
        interactionId: string;
        answer: string;
      }) => call<Turn>("turns.respond", input),
    },
    providers: {
      list: () =>
        call<
          { id: string; name: string; enabled: boolean; configured: boolean }[]
        >("providers.list", {}),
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
    tools: {
      register(handler: (input: ToolRequest) => unknown) {
        handle("tool.run", (input) => {
          if (
            !input.arguments ||
            typeof input.arguments !== "object" ||
            Array.isArray(input.arguments) ||
            typeof input.fallback !== "boolean"
          ) {
            throw new PluginError("invalid_params", "Invalid tool invocation");
          }
          return handler({
            turnId: text(input, "turnId"),
            chatId: text(input, "chatId"),
            providerId: text(input, "providerId"),
            callId: text(input, "callId"),
            ...(input.contextRef !== undefined && {
              contextRef: text(input, "contextRef"),
            }),
            arguments: input.arguments as Input,
            models: input.models as ToolRequest["models"],
            fallback: input.fallback,
          });
        });
      },
    },
    turn: {
      /** Recent completed exchanges with this provider in the running turn's chat. */
      history: () =>
        call<NonNullable<ProviderRequest["history"]>>("turn.history", {}),
      skills: () => call<ProviderSkill[]>("turn.skills", {}),
      tools: () => call<ProviderTool[]>("turn.tools", {}),
      callTool: (input: ToolCall) => call<Json>("turn.callTool", input),
      report: (input: {
        model?: string;
        activity?: Activity;
        canSteer?: boolean;
        subagent?: Subagent;
        usage?: {
          used: number;
          limit: number;
          input?: number;
          output?: number;
        };
      }) => call<unknown>("turn.report", input),
      image: (
        input:
          | Attachment
          | {
              name: string;
              mime: Exclude<Attachment["mime"], "text/plain">;
              data: { imageRef: string };
            },
      ) => call<unknown>("turn.image", input),
      steered: (input: { id: string; accepted: boolean }) =>
        call<unknown>("turn.steered", input),
      /** Live providers and trusted tool.run invocations granted turn.ask only. */
      askForm: (input: { question: string; questions: Question[] }) =>
        call<Record<string, string[]>>("turn.ask", input),
      ask: (input: { question: string; choices?: string[] }) =>
        call<string>("turn.ask", input),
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
