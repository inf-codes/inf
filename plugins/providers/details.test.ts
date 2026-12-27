import { expect, mock, test } from "bun:test";
import { type Action, isObject, type Json } from "@inf.codes/plugin-sdk";
import { fetchDetails, parseDetails } from "./details";
import { readContext, readSubagents } from "./model";

const raw = {
  id: "t",
  provider: "example",
  status: "completed",
  activities: [],
  events: [{ type: "steer", text: "follow up" }],
};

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
