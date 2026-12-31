import { expect, test } from "bun:test";
import { chatMemory, remember } from "../disclosure";

test("chat preferences stay with their client and expire in write order", () => {
  const query = async () => {
    throw Error("The view cache must not query Core");
  };
  const { choices } = chatMemory(query);
  remember(choices, "command", true, 2);
  remember(choices, "group", true, 2);
  remember(choices, "command", false, 2);
  remember(choices, "patch", true, 2);
  remember(choices, "x".repeat(2049), false, 2);
  expect([...chatMemory(query).choices]).toEqual([
    ["command", false],
    ["patch", true],
  ]);
  expect(chatMemory(query.bind(null)).choices.size).toBe(0);
});
