import { expect, test } from "bun:test";
import { start, withNotebook } from "./harness";

function request(chatId: string, text: string) {
  return {
    chatId,
    text,
    providerId: "inf.provider-test",
    operationId: crypto.randomUUID(),
  };
}

test("chat metadata is revisioned, archived threads are read-only and deleted content leaves snapshots", async () => {
  const core = start();
  try {
    const { chat } = await core.open("New chat");
    const chatId = chat.id;
    const get = () => core.conversation("get", { chatId });
    const update = (expectedRevision: number, change: object) =>
      core.conversation("update", { chatId, expectedRevision, ...change });
    const first = request(chatId, "A   new\nconversation");
    const turn = await core.conversation("send", first);
    await core.waitFor(turn.id, "completed");
    expect(await get()).toMatchObject({
      title: "A new conversation",
      archived: false,
      pinned: false,
      revision: 2,
    });
    await expect(update(1, { pinned: true })).rejects.toMatchObject({
      code: "revision_conflict",
    });
    expect(await update(2, { pinned: true, archived: true })).toMatchObject({
      pinned: true,
      archived: true,
      revision: 3,
    });
    await expect(
      core.conversation("send", request(chatId, "blocked")),
    ).rejects.toMatchObject({ code: "archived" });
    expect((await core.conversation("send", first)).id).toBe(turn.id);
    expect(await update(3, { archived: false })).toMatchObject({
      pinned: true,
      archived: false,
    });
    const waiting = await core.conversation("send", request(chatId, "/wait"));
    await expect(update(4, { deleted: true })).rejects.toMatchObject({
      code: "chat_busy",
    });
    await core.conversation("cancel", { turnId: waiting.id });
    expect(await update(4, { deleted: true })).toEqual({
      id: chatId,
      deleted: true,
    });
    await expect(get()).rejects.toMatchObject({ code: "not_found" });
    expect(await core.call("state.snapshot")).toMatchObject({
      chats: [],
      messages: [],
      turns: [],
    });
    expect(await core.conversation("history", { chatId })).toEqual([]);
  } finally {
    await core.stop();
  }
});

test("queued input is claimed once after completion, supports cancellation, forks include exactly the selected prefix", async () => {
  const core = start();
  try {
    const { chat } = await core.open();
    const chatId = chat.id;
    const a = await core.conversation("send", request(chatId, "/ask Choose"));
    const wait = await core.waitFor(a.id, "waiting_for_input");
    const next = request(chatId, "next");
    const b = await core.conversation("queue", next);
    expect(b.status).toBe("queued");
    expect(await core.conversation("queue", next)).toEqual(b);
    await expect(
      core.conversation("queue", { ...next, model: "changed" }),
    ).rejects.toMatchObject({ code: "operation_conflict" });
    const dropped = await core.conversation(
      "queue",
      request(chatId, "drop me"),
    );
    await core.conversation("dequeue", { chatId, id: dropped.id });
    expect(await core.conversation("queued", { chatId })).toHaveLength(1);
    await core.conversation("respond", {
      turnId: a.id,
      interactionId: wait.interactionId,
      answer: "yes",
    });
    await core.waitFor(b.id, "completed");
    expect((await core.conversation("queue", next)).id).toBe(b.id);
    expect(await core.conversation("queued", { chatId })).toEqual([]);
    const history = (chatId: string) =>
      core.conversation("history", { chatId });
    expect(
      (await history(chatId)).map((r: { text: string }) => r.text),
    ).toEqual(["/ask Choose", "yes", "Echo: yes", "next", "Echo: next"]);
    const params = { chatId, turnId: a.id, operationId: "one-fork" };
    const branch = await core.conversation("fork", params);
    expect(branch.id).not.toBe(chatId);
    expect(await core.conversation("fork", params)).toEqual(branch);
    const messages = await history(branch.id);
    expect(messages.map((r: { text: string }) => r.text)).toEqual([
      "/ask Choose",
      "yes",
      "Echo: yes",
    ]);
    expect(messages[0].turnId).not.toBe(a.id);
    const forkTurn = await core.conversation(
      "send",
      request(branch.id, "in branch"),
    );
    await core.waitFor(forkTurn.id, "completed");
    expect((await history(chatId)).at(-1).text).toBe("Echo: next");
  } finally {
    await core.stop();
  }
});

test("notebook attachments are validated, loaded separately and survive a restart at the size limit", async () => {
  let core = await withNotebook();
  try {
    const { chat } = await core.open();
    const attachment = {
      name: "sample.txt",
      mime: "text/plain",
      data: Buffer.alloc(1_800_000, 65).toString("base64"),
    };
    const input = {
      ...request(chat.id, "Stored locally"),
      providerId: "inf.provider-notes",
      attachments: [attachment],
    };
    const send = (attachments: unknown[]) =>
      core.conversation("send", { ...input, attachments });
    for (const invalid of [
      [{ ...attachment, mime: "image/jpeg", data: "YWJj" }],
      [{ ...attachment, data: "not base64" }],
      Array(17).fill({ ...attachment, data: "YQ==" }),
    ]) {
      await expect(send(invalid)).rejects.toMatchObject({
        code: "invalid_params",
      });
    }
    const turn = await send(input.attachments);
    await core.waitFor(turn.id, "completed");
    await core.stop();
    core = await withNotebook(core.profile);
    const snapshot = await core.call("state.snapshot");
    expect(snapshot.turns[0].attachments).toEqual([
      { name: attachment.name, mime: attachment.mime },
    ]);
    expect(snapshot.messages).toHaveLength(1);
    const data = await core.conversation("attachments", { turnId: turn.id });
    expect(data[0].data === attachment.data).toBe(true);
    await expect(send([])).rejects.toMatchObject({
      code: "operation_conflict",
    });
  } finally {
    await core.stop();
  }
}, 15000);
