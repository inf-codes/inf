import { expect, test } from "bun:test";
import type { Message, Turn } from "@inf.codes/plugin-sdk/server";
import { recentMessages } from "../assist";

function page(id: string, text: string, answer: string, hasMore = true) {
  const message = (role: Message["role"], text: string): Message => ({
    role,
    text,
    id: role + id,
    chatId: "chat",
    turnId: id,
  });
  return {
    messages: [message("user", text), message("assistant", answer)],
    turns: [{ id } as Turn],
    hasMore,
  };
}

test("metadata keeps the user request alongside a long answer without splitting a character", async () => {
  const recent = await recentMessages(
    {
      async page() {
        throw Error("Read unnecessary history");
      },
    },
    "chat",
    page("last", "Why?", "Answer".repeat(4000) + "🔎".repeat(2000)),
    4000,
  );
  expect(recent[0]).toEqual({ role: "user", text: "Why?" });
  expect(recent[1]).toEqual({ role: "assistant", text: "🔎".repeat(1998) });
});

test("metadata pages backwards to its limit in chronological order and redacts before slicing", async () => {
  const seen: string[] = [];
  const recent = await recentMessages(
    {
      async page({ chatId, beforeTurnId }) {
        expect(chatId).toBe("chat");
        seen.push(String(beforeTurnId));
        if (beforeTurnId !== "last") throw Error("Read unnecessary history");
        return page("old", "Oldest".repeat(500), `sk-${"secret".repeat(300)}`);
      },
    },
    "chat",
    page("last", "Latest", "Done"),
    100,
  );
  expect(seen).toEqual(["last"]);
  expect(recent).toEqual([
    { role: "user", text: "Oldest".repeat(14).slice(0, 80) },
    { role: "assistant", text: "[redacted]" },
    { role: "user", text: "Latest" },
    { role: "assistant", text: "Done" },
  ]);
});
