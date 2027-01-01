import { expect, test } from "bun:test";
import { start } from "./harness";

test("a subchat starts empty and inherits only the saved provider and model", async () => {
  const core = start();
  try {
    const { chat: parent } = await core.open();
    const selection = { providerId: "inf.provider-test", model: "saved" };
    await core.conversation("setProvider", {
      chatId: parent.id,
      ...selection,
      expectedRevision: 0,
    });
    await core.conversation("update", {
      chatId: parent.id,
      expectedRevision: parent.revision,
      pinned: true,
    });
    const previous = await core.conversation("send", {
      chatId: parent.id,
      operationId: "parent-message",
      text: "Parent only",
      model: "one-off",
      permission: "full",
    });
    await core.waitFor(previous.id, "completed");
    expect(previous).toMatchObject({ model: "one-off", permission: "full" });

    const request = {
      chatId: parent.id,
      workspaceId: parent.workspaceId,
      operationId: "child",
    };
    const child = await core.conversation("subchat", request);
    expect(child.id).not.toBe(parent.id);
    expect(child).toMatchObject({
      workspaceId: parent.workspaceId,
      parentChatId: parent.id,
      title: "New chat",
      pinned: false,
      archived: false,
      revision: 1,
    });
    const chatId = child.id;
    expect(await core.conversation("page", { chatId })).toEqual({
      turns: [],
      messages: [],
      hasMore: false,
    });
    expect(await core.conversation("getProvider", { chatId })).toMatchObject({
      ...selection,
      revision: 1,
    });
    const first = await core.conversation("send", {
      chatId,
      operationId: "child-message",
      text: "Child   topic",
    });
    await core.waitFor(first.id, "completed");
    expect(first).toMatchObject(selection);
    expect(first.permission ?? "read-only").toBe("read-only");

    // Replaying creation must preserve the child's new title and choices.
    await core.conversation("setProvider", {
      chatId,
      ...selection,
      model: "child-model",
      expectedRevision: 1,
    });
    expect(await core.conversation("subchat", request)).toMatchObject({
      id: chatId,
      title: "Child topic",
      parentChatId: parent.id,
    });
    expect(await core.conversation("getProvider", { chatId })).toMatchObject({
      model: "child-model",
      revision: 2,
    });
    expect(
      await core.conversation("getProvider", { chatId: parent.id }),
    ).toMatchObject(selection);
    expect(
      await core.conversation("history", { chatId: parent.id }),
    ).toHaveLength(2);
  } finally {
    await core.stop();
  }
});

test("a subchat requires the actual workspace of its parent", async () => {
  const core = start();
  try {
    const { chat: parent } = await core.open();
    const { workspace: other } = await core.plugin("inf.projects", "open", {
      scratch: true,
    });
    expect(other.id).not.toBe(parent.workspaceId);
    const request = { chatId: parent.id, operationId: "child" };
    await expect(core.conversation("subchat", request)).rejects.toMatchObject({
      code: "invalid_params",
    });
    await expect(
      core.conversation("subchat", { ...request, workspaceId: other.id }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    expect((await core.call("state.snapshot")).chats).toHaveLength(2);
  } finally {
    await core.stop();
  }
});

test("nested subchats survive restarts, archive and deletion of their parent", async () => {
  let core = start();
  try {
    const { chat: parent } = await core.open();
    const workspaceId = parent.workspaceId;
    const create = (chatId: string, operationId: string) =>
      core.conversation("subchat", { chatId, workspaceId, operationId });
    const child = await create(parent.id, "child");
    const nested = await create(child.id, "nested");
    expect(nested).toMatchObject({
      parentChatId: child.id,
      workspaceId,
    });
    await core.stop();
    core = start(core.profile);
    expect(await create(child.id, "nested")).toEqual(nested);
    await expect(create(parent.id, "nested")).rejects.toMatchObject({
      code: "operation_conflict",
    });
    const archived = await core.conversation("update", {
      chatId: parent.id,
      expectedRevision: parent.revision,
      archived: true,
    });
    expect(await create(parent.id, "child")).toEqual(child);
    await expect(create(parent.id, "blocked")).rejects.toMatchObject({
      code: "invalid_params",
    });
    expect(await core.conversation("get", { chatId: child.id })).toEqual(child);
    await core.conversation("update", {
      chatId: parent.id,
      expectedRevision: archived.revision,
      deleted: true,
    });
    expect(await create(parent.id, "child")).toEqual(child);
    await expect(create(parent.id, "missing")).rejects.toMatchObject({
      code: "invalid_params",
    });
    const remaining = await core.conversation("list", { workspaceId });
    expect(remaining).toHaveLength(2);
    expect(remaining).toContainEqual(child);
    expect(remaining).toContainEqual(nested);
    expect((await core.call("state.snapshot")).chats).toEqual(remaining);
  } finally {
    await core.stop();
  }
}, 15000);
