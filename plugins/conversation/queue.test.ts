import { expect, test } from "bun:test";
import type { QueuePolicyInput } from "@inf.codes/plugin-sdk/server";
import { schedule } from "./queue.ts";
import invoke from "./server.ts";

const idle = {
  event: "submit",
  chatId: "a",
  pending: 0,
  unpaused: 0,
  active: false,
  ready: false,
  capacity: true,
  enqueue: false,
} satisfies QueuePolicyInput;

test("send starts in an idle chat and respects admission and older work", async () => {
  expect(await invoke("schedule", idle)).toEqual({ action: "start" });
  expect(schedule({ ...idle, enqueue: true })).toEqual({ action: "start" });
  expect(schedule({ ...idle, capacity: false })).toEqual({ action: "enqueue" });
  expect(schedule({ ...idle, ready: true })).toEqual({ action: "enqueue" });
});

test("only explicit queue requests append to busy chats and never exceed 12", () => {
  for (const busy of [
    { ...idle, active: true, capacity: false },
    { ...idle, unpaused: 1, pending: 1, ready: true },
  ]) {
    expect(schedule(busy)).toEqual({ action: "busy" });
    expect(schedule({ ...busy, pending: 11, enqueue: true })).toEqual({
      action: "enqueue",
    });
    expect(schedule({ ...busy, pending: 12, enqueue: true })).toEqual({
      action: "full",
    });
  }
});

test("the first eligible message wins across chats", () => {
  const first = { chatId: "b", id: "z" };
  const last = { chatId: "a", id: "a" };
  expect(schedule({ event: "select", candidates: [first, last] })).toEqual({
    id: first.id,
  });
  expect(schedule({ event: "select", candidates: [] })).toEqual({ id: null });
});

test("failure and cancellation hold follow-ups until a fresh turn succeeds", () => {
  const chat = { event: "settled", chatId: "a", pending: 12 } as const;
  for (const status of ["failed", "cancelled"] as const) {
    expect(schedule({ ...chat, status, unpaused: 12 })).toEqual({
      action: "pause",
    });
  }
  // Starting the recovery turn doesn't consume another pending slot.
  expect(schedule({ ...idle, pending: 12 })).toEqual({ action: "start" });
  expect(schedule({ ...idle, pending: 12, capacity: false })).toEqual({
    action: "full",
  });
  expect(schedule({ ...chat, status: "completed", unpaused: 0 })).toEqual({
    action: "resume",
  });
});
