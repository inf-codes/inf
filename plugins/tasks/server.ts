import {
  definePlugin,
  type Input,
  integer,
  PluginError,
  type SqlValue,
  text,
} from "@inf.codes/plugin-sdk/server";

type Task = {
  taskId: number;
  chatId: string;
  title: string;
  priority: "low" | "normal" | "high";
  status: "active" | "archived";
  revision: number;
};

const priorityKey = { scope: "profile", key: "defaultPriority" } as const;
const fields = "taskId, chatId, title, priority, status, revision";

function priority(value: unknown): Task["priority"] {
  if (value === "low" || value === "normal" || value === "high") return value;
  throw new PluginError(
    "invalid_params",
    "Choose low, normal or high priority",
  );
}

function status(value: unknown): Task["status"] {
  if (value === "active" || value === "archived") return value;
  throw new PluginError("invalid_params", "Choose active or archived status");
}

function positive(input: Input, key: string) {
  const value = integer(input, key);
  if (!value)
    throw new PluginError("invalid_params", `Expected a positive ${key}`);
  return value;
}

export default definePlugin((ctx) => {
  async function get(taskId: number) {
    const row = await ctx.db.get<Task>({
      sql: `SELECT ${fields} FROM tasks WHERE taskId = ?`,
      params: [taskId],
    });
    if (!row) throw new PluginError("not_found", "Task not found");
    return row;
  }

  async function preferences() {
    const saved = await ctx.values.get(priorityKey);
    return {
      priority: saved ? priority(saved.value) : "normal",
      revision: saved?.revision ?? 0,
    };
  }

  ctx.rpc.handle("preferences", preferences);
  ctx.rpc.handle("setPreferences", async (input) => {
    const saved = await ctx.values.set({
      ...priorityKey,
      value: priority(input.priority),
      expectedRevision: integer(input, "expectedRevision"),
    });
    return { priority: saved.value, revision: saved.revision };
  });
  ctx.rpc.handle("get", (input) => get(positive(input, "taskId")));
  ctx.rpc.handle("create", async (input) => {
    const chatId = text(input, "chatId");
    const title = text(input, "title").trim();
    if (title.length > 200)
      throw new PluginError(
        "invalid_params",
        "Task titles can have up to 200 characters",
      );
    const operationId =
      input.operationId === undefined ? null : text(input, "operationId");
    const requested =
      input.priority === undefined ? null : priority(input.priority);
    await ctx.chats.get({ chatId });
    const effective = requested ?? (await preferences()).priority;
    // The creation payload is immutable. A duplicate key must match the
    // original request even if the task was archived or preferences changed.
    const request = JSON.stringify([chatId, title, requested]);
    const created = await ctx.db.run({
      sql: "INSERT INTO tasks (chatId, title, priority, operationId, request) VALUES (?, ?, ?, ?, ?) ON CONFLICT(operationId) DO NOTHING",
      params: [chatId, title, effective, operationId, request],
    });
    let taskId = created.lastInsertRowid;
    let original = effective;
    if (!created.changes) {
      const row = await ctx.db.get<
        Pick<Task, "taskId" | "priority"> & { request: string }
      >({
        sql: "SELECT taskId, priority, request FROM tasks WHERE operationId = ?",
        params: [operationId],
      });
      if (!row || row.request !== request)
        throw new PluginError(
          "operation_conflict",
          "Operation ID used for another task",
        );
      taskId = row.taskId;
      original = row.priority;
    }
    return {
      taskId,
      chatId,
      title,
      priority: original,
      status: "active",
      revision: 1,
    };
  });

  ctx.rpc.handle("list", async (input) => {
    const limit = input.limit === undefined ? 20 : positive(input, "limit");
    if (limit > 100)
      throw new PluginError(
        "invalid_params",
        "Limit must be between 1 and 100",
      );
    let sql = `SELECT ${fields} FROM tasks WHERE status = ?`;
    const params: SqlValue[] = [
      input.status === undefined ? "active" : status(input.status),
    ];
    if (input.chatId !== undefined) {
      sql += " AND chatId = ?";
      params.push(text(input, "chatId"));
    }
    if (input.cursor !== undefined) {
      sql += " AND taskId < ?";
      params.push(positive(input, "cursor"));
    }
    const items = await ctx.db.all<Task>({
      sql: `${sql} ORDER BY taskId DESC LIMIT ?`,
      params: [...params, limit + 1],
    });
    const more = items.length > limit;
    if (more) items.pop();
    return { items, nextCursor: more ? items.at(-1)?.taskId : null };
  });

  ctx.rpc.handle("setStatus", async (input) => {
    const task = await get(positive(input, "taskId"));
    const next = status(input.status);
    const revision = positive(input, "expectedRevision");
    const result = await ctx.db.run({
      sql: "UPDATE tasks SET status = ?, revision = revision + 1 WHERE taskId = ? AND revision = ?",
      params: [next, task.taskId, revision],
    });
    if (!result.changes)
      throw new PluginError(
        "revision_conflict",
        "Task changed. Reload and try again.",
      );
    return { ...task, status: next, revision: revision + 1 };
  });
});
