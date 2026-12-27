import { expect, test } from "bun:test";
import { parseMemory } from "./cli";

test("the agent CLI binds project and global operations to the active chat", () => {
  expect(parseMemory(["list", "--limit", "3", "--offset", "2"], "a")).toEqual({
    method: "catalog",
    payload: { chatId: "a", limit: 3, offset: 2 },
  });
  expect(
    parseMemory(
      ["search", "сборка", "Bun", "--scope", "global", "--json"],
      "b",
    ),
  ).toEqual({
    method: "search",
    payload: { query: "сборка Bun", scope: "global", chatId: "b" },
  });
  expect(parseMemory(["get", "slug", "--project-id", "p"])).toEqual({
    method: "get",
    payload: { id: "slug", projectId: "p" },
  });
  for (const flag of ["--chat-id", "--project-id"]) {
    expect(() => parseMemory(["get", "slug", flag, "other"], "a")).toThrow();
  }
  expect(() =>
    parseMemory(["list", "--chat-id", "a", "--project-id", "b"]),
  ).toThrow();
  expect(() => parseMemory(["catalog", "--scope", "project"])).toThrow();
});

test("writes require explicit scope, reason and the last read version for changes", () => {
  const fields = [
    "--name",
    "checks",
    "--summary",
    "Run checks",
    "--details",
    "bun test",
    "--reason",
    "Verified",
  ];
  const args = ["add", ...fields, "--scope", "project"];
  expect(
    parseMemory(
      [
        ...args,
        "--tag",
        "test,cli",
        "--tags",
        "bun",
        "--pinned",
        "--importance",
        "0",
      ],
      "a",
    ),
  ).toEqual({
    method: "add",
    payload: {
      scope: "project",
      name: "checks",
      summary: "Run checks",
      details: "bun test",
      reason: "Verified",
      tags: ["test", "cli", "bun"],
      pinned: true,
      importance: 0,
      chatId: "a",
    },
  });
  const change = ["id", "--expected-version", "42", "--reason", "Outdated"];
  expect(
    parseMemory(["update", ...change, "--pinned", "false", "--tag", ""])
      .payload,
  ).toEqual({
    id: "id",
    expectedVersion: 42,
    reason: "Outdated",
    pinned: false,
    tags: [],
  });
  expect(parseMemory(["forget", ...change]).payload).toEqual({
    id: "id",
    expectedVersion: 42,
    reason: "Outdated",
  });
  for (const input of [
    ["add", ...fields],
    ["add", ...fields, "--scope", "all"],
    ["add", ...fields, "--scope", ""],
    ["forget", "id", "--reason", "why"],
    ["forget", "id", "--expected-version", "1"],
    ["forget", ...change, "--details", "test"],
    ["update", ...change],
    ["update", ...change, "--importance", "101"],
    ["update", ...change, "--pinned=maybe"],
    ["history", "id", "--limit", "3.5"],
    ["catalog", "--offset", "-1"],
    ["search"],
  ])
    expect(() => parseMemory(input, "chat")).toThrow();
});
