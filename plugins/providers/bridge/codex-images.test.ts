import { expect, mock, test } from "bun:test";
import { codexImage } from "./codex-images";

const session = {
  codexThreadId: "native",
  openCodexTurnIds: new Set(["current"]),
};
const item = {
  type: "imageGeneration",
  id: "call",
  fileId: "stored",
  savedPath: "/private/path",
  status: "completed",
};
const params = { threadId: "native", turnId: "current", item };

test("the Codex translator accepts both inline and stored generations without sharing file identifiers", async () => {
  const read = mock(async () => ({ result: "inline" }));
  const start = await codexImage("item/started", params, session, read);
  expect(start?.item).toMatchObject({ status: "inProgress", result: "" });
  const inline = await codexImage(
    "item/completed",
    { ...params, item: { ...item, result: "inline" } },
    session,
    read,
  );
  expect(read).not.toHaveBeenCalled();
  const stored = await codexImage("item/completed", params, session, read);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith({
    threadId: "native",
    turnId: "current",
    itemId: "call",
    index: 0,
  });
  expect(stored).toEqual(inline);
  expect(stored?.item).toMatchObject({ status: "completed", result: "inline" });
  expect(stored?.item).not.toHaveProperty("savedPath");
  expect(stored?.item).not.toHaveProperty("fileId");
});

test("the bridge never reads other sessions, closed turns, paths, failed or interrupted images", async () => {
  const read = mock(async () => ({ result: "private" }));
  for (const other of [
    { ...params, threadId: "other" },
    { ...params, turnId: "old" },
    { ...params, item: { ...item, id: "" } },
  ]) {
    expect(
      await codexImage("item/completed", other, session, read),
    ).toBeUndefined();
  }
  for (const change of [
    { fileId: undefined },
    { failure: { type: "usageLimitExceeded" } },
    { status: "failed" },
    { status: "cancelled" },
  ]) {
    const reply = await codexImage(
      "item/completed",
      { ...params, item: { ...item, ...change } },
      session,
      read,
    );
    expect(reply?.item.result).toBe("");
  }
  expect(read).not.toHaveBeenCalled();
});

test("a missing generated image never falls back to user content or CLI diagnostics", async () => {
  for (const read of [
    async () => ({ url: "data:image/png;base64,private" }),
    async () => {
      throw Error("private diagnostic");
    },
  ]) {
    const reply = await codexImage("item/completed", params, session, read);
    expect(reply?.item.result).toBe("");
    expect(JSON.stringify(reply)).not.toContain("private");
  }
});
