import { expect, test } from "bun:test";
import { start } from "./harness";
import { partSize } from "./staged-files";

const providerId = "inf.provider-test";
const name = "test.txt";
const mime = "text/plain";
const meta = { name, mime };
const blob = (data: string) => Buffer.from(data).toString("base64");

function request(chatId: string, text = "verify") {
  return { chatId, providerId, text, operationId: crypto.randomUUID() };
}

test("staging validates bytes and boundaries and accepts an identical retransmission only", async () => {
  const core = start();
  try {
    const { chat } = await core.open();
    const { operationId, chatId } = request(chat.id);
    const part = {
      chatId,
      operationId,
      index: 0,
      ...meta,
      offset: 0,
      size: 1,
      data: blob("a"),
    };
    const stage = (overrides: object) =>
      core.conversation("stageAttachment", { ...part, ...overrides });
    for (const invalid of [
      { name: "../escape" },
      { name: "" },
      { index: 16 },
      { size: 0 },
      { size: 35 * 1024 * 1024 + 1 },
      { offset: 4 },
      { offset: 1048576 },
      { data: "invalid" },
      { data: "/w==" },
      { data: "AA==" },
      { data: "8A==" },
      { mime: "image/jpeg" },
      { mime: "text/html" },
      { size: 2 },
      { chatId: crypto.randomUUID() },
    ])
      await expect(stage(invalid)).rejects.toMatchObject({
        code: "invalid_params",
      });
    const ref = await stage({});
    expect(ref.uploadId).toBeString();
    expect(await stage({})).toEqual(ref);
    for (const changed of [
      { name: "other" },
      { data: blob("b") },
      { chatId: "changed" },
    ])
      await expect(stage(changed)).rejects.toMatchObject({
        code: "operation_conflict",
      });
    const input = {
      chatId,
      operationId,
      providerId,
      text: "valid",
      attachments: [{ ...meta, ...ref }],
    };
    const turn = await core.conversation("send", input);
    await core.waitFor(turn.id, "completed");
    expect(await stage({})).toEqual(ref);
    expect((await core.conversation("send", input)).id).toBe(turn.id);
    await expect(stage({ data: blob("x") })).rejects.toMatchObject({
      code: "operation_conflict",
    });
  } finally {
    await core.stop();
  }
}, 15000);

test("a request can claim only its own complete uploads in order, even after restart", async () => {
  let core = start();
  try {
    const { chat } = await core.open();
    const other = await core.open("Other");
    const input = request(chat.id);
    const stage = (index: number, size: number, data: Buffer, offset = 0) =>
      core.conversation("stageAttachment", {
        chatId: input.chatId,
        operationId: input.operationId,
        ...meta,
        index,
        size,
        offset,
        data: data.toString("base64"),
      });
    const first = { ...meta, ...(await stage(0, 1, Buffer.from("x"))) };
    const bytes = Buffer.alloc(partSize, 97);
    bytes[partSize - 1] = 0xf0;
    const second = { ...meta, ...(await stage(1, partSize + 3, bytes)) };
    const attachments = [first, second];
    const send = (overrides: object = {}) =>
      core.conversation("send", { ...input, attachments, ...overrides });
    await expect(send()).rejects.toMatchObject({ code: "invalid_params" });
    await expect(
      stage(1, partSize + 3, Buffer.from("abc"), 1048576),
    ).rejects.toMatchObject({ code: "invalid_params" });
    await core.stop();
    core = start(core.profile);
    expect(
      (await stage(1, partSize + 3, Buffer.from([0x9f, 0x9a, 0xb2]), 1048576))
        .uploadId,
    ).toBe(second.uploadId);
    for (const invalid of [
      { chatId: other.chat.id },
      { operationId: "other" },
      { attachments: [second, first] },
      { attachments: [first, first] },
      { attachments: [first, { ...second, name: "changed.txt" }] },
      { attachments: [first, { ...second, mime: "image/jpeg" }] },
      { attachments: [first, { ...meta, data: "YQ==" }] },
      { attachments: [{ ...meta, data: "YQ==" }, second] },
      { attachments: [first, { ...second, data: "YQ==" }] },
    ])
      await expect(send(invalid)).rejects.toMatchObject({
        code: "invalid_params",
      });
    const { id: turnId } = await send();
    const turn = await core.waitFor(turnId, "completed");
    expect(turn.attachmentsChunked).toBe(true);
    expect(turn.attachments).toEqual([meta, meta]);
    expect(JSON.stringify(await core.call("state.snapshot"))).not.toContain(
      first.uploadId,
    );
    await core.stop();
    core = start(core.profile);
    const read = (part: object) =>
      core.conversation("attachments", { turnId, ...part });
    await expect(read({})).rejects.toMatchObject({ code: "output_limit" });
    for (const invalid of [
      { index: 2, offset: 0 },
      { index: 0, offset: 1048576 },
      { index: 0, offset: 1 },
      { index: 16, offset: 0 },
    ])
      await expect(read(invalid)).rejects.toMatchObject({
        code: "invalid_params",
      });
    const [page] = await read({ index: 1, offset: 0 });
    expect(page.more).toBe(true);
    expect(Buffer.from(page.data, "base64").equals(bytes)).toBe(true);
    const [end] = await read({ index: 1, offset: page.data.length });
    expect(end.more).toBe(false);
    expect(Buffer.from(end.data, "base64")).toEqual(
      Buffer.from([0x9f, 0x9a, 0xb2]),
    );
    const fork = await core.conversation("fork", {
      chatId: chat.id,
      turnId,
      operationId: crypto.randomUUID(),
    });
    const history = await core.conversation("history", { chatId: fork.id });
    expect(
      (await read({ turnId: history[0].turnId, index: 0, offset: 0 }))[0].data,
    ).toBe(blob("x"));
  } finally {
    await core.stop();
  }
}, 20000);

test("a queued set of 16 attachments survives admission, cancellation and retry", async () => {
  const core = start();
  try {
    const { chat } = await core.open();
    const blocker = await core.conversation(
      "send",
      request(chat.id, "/ask Choose"),
    );
    const question = await core.waitFor(blocker.id, "waiting_for_input");
    const queue = async (text: string, count: number) => {
      const input = request(chat.id, text);
      const attachments = [];
      for (let index = 0; index < count; index++) {
        const data = blob(String.fromCharCode(65 + index));
        const ref = await core.conversation("stageAttachment", {
          chatId: chat.id,
          operationId: input.operationId,
          index,
          ...meta,
          size: 1,
          offset: 0,
          data,
        });
        attachments.push({ ...meta, ...ref });
      }
      return core.conversation("queue", { ...input, attachments });
    };
    const skipped = await queue("skip", 1);
    expect(skipped.status).toBe("queued");
    await core.conversation("dequeue", { chatId: chat.id, id: skipped.id });
    await expect(
      core.conversation("attachments", {
        turnId: skipped.id,
        index: 0,
        offset: 0,
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    const pending = await queue("/wait", 16);
    expect(pending.status).toBe("queued");
    expect(pending.attachments).toEqual(Array(16).fill(meta));
    expect(pending.attachmentsChunked).toBe(true);
    await core.conversation("respond", {
      turnId: blocker.id,
      interactionId: question.interactionId,
      answer: "yes",
    });
    await core.waitFor(pending.id, "running");
    await core.conversation("cancel", { turnId: pending.id });
    await core.waitFor(pending.id, "cancelled");
    const retry = await core.conversation("retry", {
      turnId: pending.id,
      operationId: crypto.randomUUID(),
    });
    expect(retry.retryOf).toBe(pending.id);
    for (const turnId of [pending.id, retry.id]) {
      const [last] = await core.conversation("attachments", {
        turnId,
        index: 15,
        offset: 0,
      });
      expect(last.data).toBe(blob("P"));
    }
    await core.conversation("cancel", { turnId: retry.id });
  } finally {
    await core.stop();
  }
}, 15000);
