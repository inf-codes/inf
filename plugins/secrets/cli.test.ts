import { expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Json } from "@inf.codes/plugin-sdk/rpc";
import { parseSecret, requestSecrets, secretHelp } from "./cli";
import { validValue } from "./field";

const args = [
  "request",
  "FIRST",
  "SECOND",
  "--write-env",
  ".env.local",
  "--purpose",
  "Set up service",
  "--describe",
  "FIRST",
  "One",
  "--describe",
  "SECOND=Two",
];
const standalone = parseSecret([...args, "--chat-id", "chat"]);

test("agent requests bind chat, turn and working directory; standalone paths belong to the target", () => {
  expect(standalone).toEqual({
    names: ["FIRST", "SECOND"],
    chatId: "chat",
    writeEnv: ".env.local",
    purpose: "Set up service",
    describe: { FIRST: "One", SECOND: "Two" },
  });
  expect(parseSecret(args, "agent", "turn")).toEqual({
    ...standalone,
    chatId: "agent",
    turnId: "turn",
    writeEnv: resolve(".env.local"),
  });
  expect(() => parseSecret(args)).toThrow(secretHelp);
  expect(() => parseSecret(args, "agent")).toThrow(secretHelp);
  expect(() =>
    parseSecret([...args, "--chat-id", "other"], "agent", "turn"),
  ).toThrow(secretHelp);
});

test("CLI rejects pasted assignments, unknown flags and mismatched descriptions without echoing input", () => {
  for (const extra of [
    ["NAME=fixture-entry"],
    ["--fixture-entry"],
    ["FIRST"],
    ["1BAD"],
    ["--describe", "OTHER", "fixture-entry"],
    ["--describe", "FIRST=fixture-entry"],
    ["--describe", "FIRST"],
    ["--describe", "FIRST="],
  ]) {
    const parse = () => parseSecret([...args, ...extra], "agent", "turn");
    expect(parse).toThrow();
    expect(parse).not.toThrow(/fixture-entry/);
  }
  expect(validValue("😀".repeat(4096))).toBe(true);
  for (const value of ["", "\0", "a\n", "\rB", "a\u007f", "😀".repeat(4097)]) {
    expect(validValue(value)).toBe(false);
  }
});

test("CLI waits on the original node and prints only names, path and counts", async () => {
  const calls: [string, Json | undefined][] = [];
  const expected = {
    path: "/project/.env.local",
    names: ["FIRST", "SECOND"],
    added: 1,
    updated: 1,
    unchanged: 0,
  };
  const receipt = await requestSecrets(
    async (plugin, method, payload, target): Promise<Json> => {
      expect([plugin, target]).toEqual(["secrets", "server"]);
      calls.push([method, payload]);
      if (method === "request") return { requestId: "ticket" };
      if (calls.length === 2) return { status: "pending" };
      return {
        status: "written",
        result: { ...expected, values: { FIRST: "fixture-entry" } },
      };
    },
    standalone,
    "server",
  );
  const key = { requestId: "ticket", chatId: "chat" };
  expect(calls).toEqual([
    ["request", standalone],
    ["status", key],
    ["status", key],
  ]);
  expect(receipt).toEqual(expected);
});

test("aborting requests cancels only the issued ticket and never submits values", async () => {
  const calls: string[] = [];
  const controller = new AbortController();
  const task = requestSecrets(
    async (_, method, payload) => {
      calls.push(method);
      if (method === "request") {
        controller.abort();
        return { requestId: "ticket" };
      }
      expect(payload).toEqual({ requestId: "ticket", chatId: "chat" });
      return true;
    },
    standalone,
    undefined,
    controller.signal,
  );
  await expect(task).rejects.toThrow("cancelled");
  expect(calls).toEqual(["request", "cancel"]);
});

test("unknown outcomes, conflicts and malformed receipts cannot prompt an automatic replay", async () => {
  for (const status of [
    "unknown",
    "cancelled",
    "written",
    "conflict",
    "failed",
  ]) {
    const calls: string[] = [];
    const task = requestSecrets(async (_, method): Promise<Json> => {
      calls.push(method);
      if (method === "request") return { requestId: "ticket" };
      if (status === "unknown") throw Error("outcome_unknown");
      return { status, result: { values: "fixture-entry" } };
    }, standalone);
    await expect(task).rejects.toThrow();
    expect(calls).toEqual(["request", "status"]);
  }
});
