import { expect, test } from "bun:test";
import { start } from "./harness";

test("task creation is idempotent and status and defaults have independent revisions", async () => {
  const core = start();
  try {
    const tasks = (method: string, params = {}) =>
      core.plugin("inf.tasks", method, params);
    const { chat } = await core.open();
    const create = {
      chatId: chat.id,
      title: "Check sidebar",
      operationId: "op-1",
    };
    const first = await tasks("create", create);
    expect(first).toMatchObject({
      status: "active",
      priority: "normal",
      revision: 1,
    });
    expect(await tasks("create", create)).toEqual(first);
    await expect(
      tasks("create", { ...create, title: "Another task" }),
    ).rejects.toMatchObject({ code: "operation_conflict" });
    await expect(
      tasks("create", { ...create, chatId: "missing", operationId: "unknown" }),
    ).rejects.toThrow();
    expect(await tasks("preferences")).toEqual({
      priority: "normal",
      revision: 0,
    });
    expect(
      await tasks("setPreferences", { priority: "high", expectedRevision: 0 }),
    ).toEqual({ priority: "high", revision: 1 });
    await expect(
      tasks("setPreferences", { priority: "low", expectedRevision: 0 }),
    ).rejects.toMatchObject({ code: "revision_conflict" });
    const second = await tasks("create", { chatId: chat.id, title: "Second" });
    const third = await tasks("create", {
      chatId: chat.id,
      title: "Third",
      priority: "low",
    });
    expect(second.priority).toBe("high");
    expect(third.priority).toBe("low");
    const page = await tasks("list", { limit: 2 });
    expect(page.items).toEqual([third, second]);
    expect(
      await tasks("list", {
        cursor: page.nextCursor,
        limit: 2,
        chatId: chat.id,
      }),
    ).toEqual({ items: [first], nextCursor: null });
    expect(await tasks("list", { chatId: "other" })).toEqual({
      items: [],
      nextCursor: null,
    });
    await expect(tasks("list", { limit: 101 })).rejects.toThrow();
    const archived = await tasks("setStatus", {
      taskId: first.taskId,
      status: "archived",
      expectedRevision: 1,
    });
    expect(archived).toEqual({ ...first, status: "archived", revision: 2 });
    await expect(
      tasks("setStatus", {
        taskId: first.taskId,
        status: "active",
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code: "revision_conflict" });
    expect(await tasks("create", create)).toEqual(first);
    expect(await tasks("list", { status: "archived" })).toEqual({
      items: [archived],
      nextCursor: null,
    });
    await core.stop();
    const reopened = start(core.profile);
    try {
      expect(
        await reopened.plugin("inf.tasks", "get", { taskId: first.taskId }),
      ).toEqual(archived);
      expect(await reopened.plugin("inf.tasks", "preferences")).toEqual({
        priority: "high",
        revision: 1,
      });
      expect(
        await reopened.plugin("inf.tasks", "setStatus", {
          taskId: first.taskId,
          status: "active",
          expectedRevision: 2,
        }),
      ).toEqual({ ...first, revision: 3 });
    } finally {
      await reopened.stop();
    }
  } finally {
    await core.stop();
  }
});
