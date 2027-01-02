import type {
  Chat,
  Message,
  Selection,
  Snapshot,
  Turn,
} from "@inf.codes/ui-runtime";
import { type Action, type Command, commands, parseCommand } from "./commands";

export type Host = {
  state: Snapshot;
  selection: Pick<Selection, "workspace" | "chat" | "openChat">;
  invoke<T>(
    plugin: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<T>;
  signal?: AbortSignal;
};
export type Row = {
  label: string;
  detail?: string;
  id?: string;
  chatId?: string;
  turnId?: string;
};
export type Outcome = { items: Row[]; nextOffset?: number };
export class Unavailable extends Error {}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Unavailable();
  return value;
}

function requireOne<T>(items: T[]) {
  if (items.length !== 1) throw new Unavailable();
  return items[0];
}
function matches(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}
function range(items: Row[], { query, offset = 0 }: Command): Outcome {
  const filtered = query
    ? items.filter(
        (row) =>
          row.label.toLowerCase().includes(query.toLowerCase()) ||
          row.id === query,
      )
    : items;
  return {
    items: filtered.slice(offset, offset + 20),
    ...(filtered.length > offset + 20 ? { nextOffset: offset + 20 } : {}),
  };
}
function row(chat: Chat, detail?: string): Row {
  return { chatId: chat.id, label: chat.title.slice(0, 240), detail };
}
type Task = {
  taskId: number;
  revision: number;
  title: string;
  status: string;
  chatId: string;
};
const taskRow = (task: Task): Row => ({
  id: String(task.taskId),
  label: task.title,
  detail: task.status,
  chatId: task.chatId,
});
const clip = (text: string) =>
  text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
const agentActions = ["send", "queue", "start", "provider"];

function providersFor(state: Snapshot) {
  return state.plugins.filter(
    (p) =>
      p.provider &&
      p.enabled !== false &&
      p.configured !== false &&
      p.id !== "inf.provider-freehand" &&
      p.id !== "inf.provider-notes",
  );
}

export function availableActions(state: Snapshot): Action[] {
  const enabled = new Set(
    state.plugins.filter((p) => p.enabled !== false).map((p) => p.id),
  );
  const hasProvider = providersFor(state).length > 0;
  return (Object.keys(commands) as Action[]).filter((action) => {
    if (["tasks", "addTask", "finishTask", "restoreTask"].includes(action))
      return enabled.has("inf.tasks");
    if (action === "notes" || action === "addNote")
      return enabled.has("inf.notes");
    if (
      ["create", "worktree", "start"].includes(action) &&
      !enabled.has("inf.projects")
    )
      return false;
    if (agentActions.includes(action) && !hasProvider) return false;
    return (
      [
        "projects",
        "chats",
        "info",
        "open",
        "create",
        "worktree",
        "providers",
      ].includes(action) || enabled.has("inf.conversation")
    );
  });
}
export async function executeCommand(
  raw: unknown,
  { state, selection, invoke, signal }: Host,
  operationId: string,
): Promise<Outcome> {
  signal?.throwIfAborted();
  const parsed = parseCommand(raw);
  if (!parsed || !availableActions(state).includes(parsed.action))
    throw new Unavailable();
  const command = parsed;
  const { action, title, text, model } = command;
  const conversation = <T>(method: string, params: Record<string, unknown>) =>
    invoke<T>("inf.conversation", method, params);
  const fields = commands[action].split(" ");
  const onChat =
    fields.some((f) => f.startsWith("chat")) &&
    (action !== "tasks" || command.chat);
  const chat = onChat
    ? requireOne(
        state.chats.filter((c) =>
          !command.chat || command.chat === "current"
            ? c.id === selection.chat?.id
            : command.chat === c.id || matches(c.title, command.chat),
        ),
      )
    : undefined;
  const chatId = chat?.id;
  const turn = chat
    ? state.turns.filter((item) => item.chatId === chat.id).at(-1)
    : undefined;
  const workspaceId = command.workspace;
  const byWorkspace = fields.some((field) => field.startsWith("workspace"));
  // Personal is the built-in scratch project, even in a brand new profile.
  // Let inf.projects open it instead of guessing its location from a path.
  const personal =
    (action === "create" || action === "start") &&
    !!workspaceId &&
    matches(workspaceId, "personal");
  const workspace = personal
    ? undefined
    : byWorkspace && workspaceId && workspaceId !== "current"
      ? requireOne(
          state.workspaces.filter(
            (w) =>
              workspaceId === w.id ||
              (!w.isWorktree &&
                state.projects.some(
                  (p) => w.projectId === p.id && matches(p.name, workspaceId),
                )),
          ),
        )
      : state.workspaces.find(
          (w) => w.id === (chat?.workspaceId ?? selection.workspace?.id),
        );
  if (!personal && (workspaceId || action === "worktree") && !workspace)
    throw new Unavailable();
  const projectName = (projectId: string) =>
    state.projects.find((p) => p.id === projectId)?.name;
  const workspaceName =
    workspace &&
    [
      projectName(workspace.projectId),
      workspace.isWorktree ? workspace.path.split(/[\\/]/).at(-1) : null,
    ]
      .filter(Boolean)
      .join(" / ");
  const providers = providersFor(state);
  const requested = command.provider;
  const provider = requested
    ? requireOne(
        providers.filter(
          (p) =>
            p.provider &&
            (p.provider.id === requested ||
              p.id === requested ||
              matches(p.provider.name, requested)),
        ),
      )
    : undefined;
  if (["fork", "stop", "retry", "steer"].includes(action) && !turn)
    throw new Unavailable();
  const focus = (item: Chat, detail?: string) => {
    if (action === "open") selection.openChat(item.id);
    return { items: [row(item, detail)] };
  };

  const one = (item: Row): Outcome => ({ items: [item] });
  switch (action) {
    case "projects":
      return range(
        state.workspaces.map((w) => ({
          label: projectName(w.projectId) ?? w.id,
          id: w.id,
          detail: w.isWorktree ? w.path.split(/[\\/]/).at(-1) : undefined,
        })),
        command,
      );
    case "providers":
      return {
        items: providers.map((p) => ({
          label: p.provider?.name ?? p.id,
          id: p.provider?.id,
        })),
      };
    case "chats": {
      const latest = new Map(state.turns.map((t) => [t.chatId, t.status]));
      return range(
        state.chats
          .filter(
            (c) =>
              !!c.archived === !!command.archived &&
              (!command.workspace || c.workspaceId === workspace?.id),
          )
          .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
          .map((c) => row(c, latest.get(c.id))),
        command,
      );
    }
    case "info":
      return one(
        row(
          required(chat),
          [workspaceName, turn?.providerId, turn?.status]
            .filter(Boolean)
            .join(" · "),
        ),
      );
    case "wait":
    case "history": {
      if (action === "wait" && turn) {
        const end = Date.now() + 45000;
        let current = turn;
        while (current.status === "running" || current.status === "queued") {
          if (Date.now() > end) return one(row(required(chat), current.status));
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
          signal?.throwIfAborted();
          current = await conversation<Turn>("turn", { turnId: turn.id });
        }
        if (current.status !== "completed")
          return one(row(required(chat), current.status));
      }
      const { messages } = await conversation<{ messages: Message[] }>("page", {
        chatId,
        limit: 4,
      });
      return {
        items: messages
          .slice(-8)
          .map((m) => ({ label: m.role, detail: clip(m.text) })),
      };
    }
    case "queued": {
      const queue = await conversation<{ text: string; providerId: string }[]>(
        "queued",
        { chatId },
      );
      return {
        items: queue
          .slice(0, 8)
          .map((q) => ({ label: q.providerId, detail: clip(q.text) })),
      };
    }
    case "tasks": {
      const result = await invoke<{ items: Task[] }>("inf.tasks", "list", {
        chatId,
        status: command.archived ? "archived" : "active",
        limit: 20,
      });
      return { items: result.items.map(taskRow) };
    }
    case "addTask":
      return one(
        taskRow(
          await invoke<Task>("inf.tasks", "create", {
            chatId,
            title,
            operationId,
          }),
        ),
      );
    case "finishTask":
    case "restoreTask": {
      const task = await invoke<Task>("inf.tasks", "get", {
        taskId: command.task,
      });
      return one(
        taskRow(
          await invoke<Task>("inf.tasks", "setStatus", {
            taskId: task.taskId,
            expectedRevision: task.revision,
            status: action === "finishTask" ? "archived" : "active",
          }),
        ),
      );
    }
    case "notes": {
      const notes = await invoke<{ id: number; text: string }[]>(
        "inf.notes",
        "list",
        {},
      );
      return {
        items: notes
          .slice(0, 8)
          .map((n) => ({ label: clip(n.text), id: String(n.id) })),
      };
    }
    case "addNote": {
      const note = await invoke<{ id: number }>("inf.notes", "add", { text });
      return one({ label: clip(required(text)), id: String(note.id) });
    }
    case "worktree": {
      const created = await invoke<{ id: string }>(
        "inf.projects",
        "createWorktree",
        { projectId: workspace?.projectId, slug: title },
      );
      return one({ label: required(title), id: created.id });
    }
    case "open":
      return focus(required(chat));
    case "rename":
      return one(
        row(
          await conversation<Chat>("rename", {
            chatId,
            title,
            expectedRevision: chat?.revision,
          }),
        ),
      );
    case "pin":
    case "unpin":
    case "archive":
    case "restore":
      return one(
        row(
          await conversation<Chat>("update", {
            chatId,
            expectedRevision: chat?.revision,
            ...(action === "pin" || action === "unpin"
              ? { pinned: action === "pin" }
              : { archived: action === "archive" }),
          }),
        ),
      );
    case "subchat":
      return focus(
        await conversation<Chat>("subchat", {
          chatId,
          workspaceId: chat?.workspaceId,
          operationId,
        }),
      );
    case "fork":
      return focus(
        await conversation<Chat>("fork", {
          chatId,
          turnId: turn?.id,
          operationId,
        }),
      );
    case "steer":
    case "stop":
    case "retry": {
      const result = await conversation<Partial<Turn>>(
        action === "stop" ? "cancel" : action,
        {
          turnId: turn?.id,
          ...(action === "stop" ? {} : { operationId }),
          ...(action === "steer" ? { text } : {}),
        },
      );
      return one(row(required(chat), result.status));
    }
  }
  const saved = agentActions.includes(action)
    ? await conversation<{
        providerId: string;
        revision: number;
        model?: string;
      }>("getProvider", chatId ? { chatId } : {})
    : undefined;
  const providerId = provider?.provider?.id ?? saved?.providerId;
  if (
    action !== "create" &&
    (!providerId || !providers.some((p) => p.provider?.id === providerId))
  )
    throw new Unavailable();
  if (action === "provider") {
    await conversation("setProvider", {
      chatId,
      providerId,
      model,
      expectedRevision: saved?.revision,
    });
    return one(
      row(required(chat), [providerId, model].filter(Boolean).join(" · ")),
    );
  }
  let destination = chat;
  if (action === "create" || action === "start") {
    destination = workspace
      ? await invoke<Chat>("inf.projects", "chat", {
          workspaceId: workspace.id,
          title,
          operationId,
        })
      : (
          await invoke<{ chat: Chat }>("inf.projects", "open", {
            scratch: true,
            title,
            operationId,
          })
        ).chat;
    if (action === "create") return focus(destination);
  }
  if (!destination || !["start", "send", "queue"].includes(action))
    throw new Unavailable();
  const result = await conversation<Turn>(
    action === "queue" ? "queue" : "send",
    {
      chatId: destination.id,
      providerId,
      model:
        model ?? (saved?.providerId === providerId ? saved?.model : undefined),
      text,
      operationId: action === "start" ? crypto.randomUUID() : operationId,
      permission: "full",
    },
  );
  if (!result.id || result.chatId !== destination.id) throw Error();
  return one({ ...row(destination, result.status), turnId: result.id });
}
