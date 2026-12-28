import { expect, mock, test } from "bun:test";
import { type Action, isObject, type Json } from "@inf.codes/plugin-sdk";
import { fetchDetails, fetchSubagentLog, parseDetails } from "./details";
import { readContext, readSubagents } from "./model";

const raw = {
  id: "t",
  provider: "example",
  status: "completed",
  activities: [],
  events: [{ type: "steer", text: "follow up" }],
};

test("the selected child receives only bounded source excerpts from matching journal steps", async () => {
  const agent = { id: "agent-1", kind: "subagent", status: "running" };
  const other = { ...agent, id: "agent-2" };
  const start = { id: 1, kind: "edit", status: "running" };
  const step = { ...start, status: "completed" };
  const diff = {
    kind: "diff",
    text: "--- /dev/null\n+++ b/maze.ts\n+const n = 1;",
  };
  const code = { kind: "code", language: "python", text: "print(42)" } as const;
  const dispatch = async (): Promise<Json> => ({
    ...raw,
    subagents: [agent, other],
    activities: [
      { ...agent, step: start, at: 1 },
      { ...other, step, blocks: [{ ...diff, text: "other child" }] },
      {
        ...agent,
        step,
        at: 2,
        blocks: [
          { ...diff, output: "private", path: "../private", language: "../ts" },
          { kind: "output", text: "private" },
          code,
          { kind: "diff", text: "🦀".repeat(2048) },
        ],
      },
      {
        ...agent,
        step: { ...step, id: 2, kind: "tool" },
        blocks: [code, diff],
      },
      {
        ...agent,
        step: { ...step, id: 3, kind: "command" },
        blocks: [code, diff],
      },
      { kind: "diff", text: "parent" },
    ],
  });
  const log = await fetchSubagentLog(
    dispatch,
    "mac",
    "chat",
    "t",
    agent.id,
    false,
  );
  expect(log?.entries).toHaveLength(3);
  expect(log?.entries[0]).toMatchObject({ at: 1, step, blocks: [diff] });
  expect(log?.entries[1].blocks).toEqual([code]);
  expect(log?.entries[2].blocks).toBeUndefined();
  expect(JSON.stringify(log)).not.toMatch(/private|parent|other child|🦀/u);
});

test("the child journal keeps invocation order, scopes updates and only caches settled turns", async () => {
  const first = {
    id: 1,
    kind: "read",
    label: "src.ts",
    status: "running",
  } as const;
  const end = { ...first, status: "completed" } as const;
  const child = { kind: "subagent", id: "agent-1", status: "running" };
  const info = {
    ...raw,
    truncated: true,
    subagents: [
      { ...child, task: "Check" },
      { ...child, id: "agent-2" },
    ],
    activities: [
      { ...child, at: 1 },
      { ...child, name: "One" },
      { ...child, step: first, at: 2 },
      { ...child, id: "agent-2", step: { ...first, label: "sibling" } },
      { ...child, kind: "command", text: "parent" },
      {
        ...child,
        step: { id: 2, kind: "command", label: "bun test", status: "failed" },
        at: 3,
      },
      { ...child, step: { ...end, output: "private" }, at: 4 },
      { ...child, step: { ...end, id: 0 } },
      { ...child, step: { ...end, id: 3, kind: "unexpected" } },
      { ...child, status: "waiting", at: -1 },
    ],
  };
  let live = true;
  const dispatch = mock(
    async (_target: string, _action: Action): Promise<Json> => ({
      ...info,
      status: live ? "running" : "completed",
    }),
  );
  const read = () =>
    fetchSubagentLog(dispatch, "mac", "chat", "t", "agent-1", live);
  const log = await read();
  expect(log?.agent.task).toBe("Check");
  expect(log?.truncated).toBe(true);
  expect(log?.entries).toEqual([
    { status: "running", at: 1 },
    { status: "completed", step: end, at: 2 },
    {
      status: "failed",
      step: { id: 2, kind: "command", label: "bun test", status: "failed" },
      at: 3,
    },
    { status: "waiting", at: undefined },
  ]);
  expect(dispatch).toHaveBeenLastCalledWith("mac", {
    plugin: "providers",
    action: "details",
    payload: { id: "chat", turnId: "t" },
  });
  await read();
  expect(dispatch).toHaveBeenCalledTimes(2);
  live = false;
  await read();
  await read();
  expect(dispatch).toHaveBeenCalledTimes(3);
  expect(
    await fetchSubagentLog(dispatch, "mac", "chat", "wrong", "agent-1", true),
  ).toBeUndefined();
  expect(
    await fetchSubagentLog(dispatch, "mac", "chat", "t", "missing", false),
  ).toBeUndefined();
});

test("reused child and turn ids cannot share source blocks across chats, nodes or steps", async () => {
  const child = { kind: "subagent", id: "agent-1", status: "running" };
  const step = { id: 1, kind: "edit", status: "completed" };
  const dispatch = async (node: string, action: Action): Promise<Json> => {
    if (!isObject(action.payload)) return null;
    const text = `+${node}/${action.payload.id}`;
    return {
      ...raw,
      subagents: [child],
      activities: [
        { ...child, step, blocks: Array(17).fill({ kind: "diff", text }) },
        {
          ...child,
          step: { ...step, kind: "tool" },
          blocks: [{ kind: "code", text: "private" }],
        },
        { ...child, step: { ...step, id: 2, label: "old.ts" } },
      ],
    };
  };
  for (const [node, chat] of [
    ["a", "one"],
    ["a", "two"],
    ["b", "one"],
    ["a", "one"],
  ]) {
    const log = await fetchSubagentLog(
      dispatch,
      node,
      chat,
      "t",
      child.id,
      false,
    );
    expect(log?.entries[0].blocks).toEqual(
      Array(16).fill({ kind: "diff", text: `+${node}/${chat}` }),
    );
    expect(log?.entries[1].step?.label).toBe("old.ts");
    expect(log?.entries[1].blocks).toBeUndefined();
  }
});

test("only a matching settled turn is cached, never a live request", async () => {
  for (const status of ["running", "waiting", "cancelling"])
    expect(parseDetails({ ...raw, status }, "t")).toBeUndefined();
  expect(parseDetails(raw, "other")).toBeUndefined();
  expect(parseDetails(raw, "t")?.steers).toEqual(["follow up"]);
  const dispatch = mock(
    async (_node: string, _action: Action): Promise<Json> => raw,
  );
  const a = fetchDetails(dispatch, "mac", "chat", "t");
  expect(fetchDetails(dispatch, "mac", "chat", "t")).toBe(a);
  await a;
  await fetchDetails(dispatch, "mac", "chat", "t");
  await fetchDetails(dispatch, "linux", "chat", "t");
  await fetchDetails(dispatch, "mac", "other", "t");
  expect(dispatch).toHaveBeenCalledTimes(3);
  const next = mock(async () => null);
  await fetchDetails(next, "mac", "chat", "t");
  await fetchDetails(next, "mac", "chat", "t");
  expect(next).toHaveBeenCalledTimes(2);
});

test("historical detail loading bounds concurrency across distinct turns", async () => {
  let active = 0,
    maximum = 0;
  const dispatch = async (_node: string, action: Action): Promise<Json> => {
    active++;
    maximum = Math.max(maximum, active);
    await Promise.resolve();
    active--;
    return isObject(action.payload)
      ? { ...raw, id: action.payload.turnId }
      : null;
  };
  const rows = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      fetchDetails(dispatch, "mac", "chat", String(i)),
    ),
  );
  expect(rows.every(Boolean)).toBe(true);
  expect(maximum).toBe(3);
});

test("use the latest valid context and skip malformed subagent records", () => {
  const history: Json[] = [
    { kind: "context", used: 1 },
    { kind: "context", used: 800, limit: 10000 },
    { kind: "context", used: -1 },
  ];
  expect(readContext(null, history)).toEqual({ used: 800, limit: 10000 });
  expect(readContext({ used: 0, limit: 0 }, history)).toEqual({
    used: 0,
    limit: undefined,
  });
  expect(readContext({ used: 2.5 })).toBeUndefined();
  const valid = { id: "child", name: "Indexer", status: "completed" };
  expect(
    readSubagents([
      null,
      "no",
      {},
      { id: "malformed", status: "fake" },
      valid,
    ])?.map((a) => a.id),
  ).toEqual(["child"]);
});
