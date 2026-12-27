import { expect, mock, test } from "bun:test";
import type { Action, Json } from "@inf.codes/plugin-sdk";
import { catalog, ModelCatalog } from "./catalog";

const models = [{ id: "example" }];

test("StrictMode remounts, settings and a rapidly reopened menu share one in-flight request", async () => {
  const dispatch = mock(async (_node: string, _action: Action) => models);
  for (const id of ["codex", "claude-code", "acp"]) {
    const first = catalog(dispatch).load("mac", id);
    const remount = catalog(dispatch).load("mac", id);
    const reopened = catalog(dispatch).load("mac", id, true);
    expect(remount).toBe(first);
    expect(reopened).toBe(first);
    expect((await reopened)[0].id).toBe("example");
    expect(dispatch).toHaveBeenLastCalledWith("mac", {
      plugin: "providers",
      action: "models",
      payload: { id },
    });
  }
  expect(dispatch).toHaveBeenCalledTimes(3);
});

test("model cache expires after success, is isolated by bridge and host, and supports refresh", async () => {
  let now = 0;
  let revision = 0;
  const dispatch = mock(async () => [{ id: String(++revision) }]);
  const client = new ModelCatalog(dispatch, undefined, () => now);
  const read = async (nodeId: string, refresh = false) =>
    (await client.load(nodeId, "codex", refresh))[0].id;
  expect(await read("mac")).toBe("1");
  now = 29_999;
  expect(await read("mac")).toBe("1");
  expect(await read("server")).toBe("2");
  now++;
  expect(await read("mac")).toBe("3");
  expect(await read("mac", true)).toBe("4");
  client.invalidate("mac");
  expect(await read("mac")).toBe("5");
  expect(await read("server")).toBe("2");
  expect(catalog(dispatch)).not.toBe(catalog(async () => []));
});

test("only transient catalog errors retry, with one shared bounded backoff", async () => {
  const errors = ["busy", "busy"];
  const dispatch = mock(async () => {
    if (errors.length) throw errors.shift();
    return models;
  });
  const wait = mock(async (_ms: number) => {});
  const client = new ModelCatalog(dispatch, wait);
  const pending = client.load("mac", "codex");
  const second = client.load("mac", "codex");
  expect(await pending).toBe(await second);
  expect(dispatch).toHaveBeenCalledTimes(3);
  expect(wait.mock.calls).toEqual([[250], [750]]);
  for (const reason of [
    "failed",
    "outcome_unknown",
    "busy",
    "offline",
    "forbidden",
    "invalid_payload",
  ]) {
    const broken = mock(async () => {
      throw reason;
    });
    const isolated = new ModelCatalog(broken, wait);
    await expect(isolated.load("server", "acp")).rejects.toBe(reason);
    expect(broken).toHaveBeenCalledTimes(
      reason === "busy"
        ? 3
        : reason === "failed" || reason === "outcome_unknown"
          ? 2
          : 1,
    );
  }
});

test("invalid replies are never cached and late failures cannot evict newer results", async () => {
  let rejectOld: (error: Error) => void = () => {};
  const old = new Promise<Json>((_, reject) => {
    rejectOld = reject;
  });
  const values: (Promise<Json> | Json)[] = [{ invalid: true }, old, models];
  const dispatch = mock(async () => values.shift() ?? null);
  const client = catalog(dispatch);
  await expect(client.load("mac", "codex")).rejects.toThrow(
    "Invalid model list",
  );
  const stale = client.load("mac", "codex");
  client.invalidate("mac");
  const latest = await client.load("mac", "codex");
  rejectOld(new Error("late"));
  await expect(stale).rejects.toThrow("late");
  expect(await client.load("mac", "codex")).toBe(latest);
  expect(dispatch).toHaveBeenCalledTimes(3);
});
