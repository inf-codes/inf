import { expect, mock, test } from "bun:test";
import type { Action, Json } from "@inf.codes/plugin-sdk";
import { catalog, ModelCatalog, warmModels } from "./catalog";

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

test("a late model catalog cannot cross groups with the same node and project", async () => {
  const pending = Promise.withResolvers<Json>();
  let calls = 0;
  const dispatch = mock(async (_node: string, _action: Action) =>
    ++calls === 1 ? pending.promise : [{ id: "second" }],
  );
  const client = catalog(dispatch);
  const a = client.loader({
    session: { group: "a", live: true },
    projectId: "p",
  });
  const b = client.loader({
    session: { group: "b", live: true },
    projectId: "p",
  });
  const first = a("mac", "codex", false);
  expect((await b("mac", "codex", false))[0].id).toBe("second");
  pending.resolve([{ id: "first" }]);
  expect((await first)[0].id).toBe("first");
  expect(a.peek?.("mac", "codex")?.[0].id).toBe("first");
  expect(b.peek?.("mac", "codex")?.[0].id).toBe("second");
  expect(dispatch).toHaveBeenLastCalledWith("mac", {
    plugin: "providers",
    action: "models",
    payload: { id: "codex", projectId: "p" },
  });
});

test("a deferred metadata retry cannot send the previous group's chat ID", async () => {
  const session = { group: "a", live: true };
  const dispatch = mock(async () => {
    if (session.live) throw "busy";
    return models;
  });
  const client = new ModelCatalog(dispatch, async () => {
    session.live = false;
  });
  const stale = client.loader({ session, chatId: "previous" });
  const first = stale("mac", "codex", false);
  await expect(first).rejects.toBe("offline");
  expect(dispatch).toHaveBeenCalledTimes(1);
  const current = client.loader({ session: { group: "a", live: true } });
  expect((await current("mac", "codex", false))[0].id).toBe("example");
});

test("returning to a group never follows a retired refresh or caches its late result", async () => {
  const pending = Promise.withResolvers<Json>();
  const session = { group: "a", live: true };
  const replies: (Json | Promise<Json>)[] = [
    models,
    pending.promise,
    [{ id: "other" }],
    [{ id: "fresh" }],
  ];
  const client = catalog(mock(async () => replies.shift() ?? []));
  const first = client.loader({ session });
  await first("mac", "codex", false);
  const retired = first("mac", "codex", true);
  session.live = false;
  const other = client.loader({ session: { group: "b", live: true } });
  expect((await other("mac", "codex", false))[0].id).toBe("other");
  const current = client.loader({ session: { group: "a", live: true } });
  const fresh = current("mac", "codex", false);
  pending.resolve([{ id: "retired" }]);
  await expect(retired).rejects.toBe("offline");
  expect((await fresh)[0].id).toBe("fresh");
  expect(current.peek?.("mac", "codex")?.[0].id).toBe("fresh");
  expect(other.peek?.("mac", "codex")?.[0].id).toBe("other");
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

test("warm lists are synchronous, project scoped and reuse the owner's chat context", async () => {
  const dispatch = mock(async (_node: string, _action: Action) => models);
  const client = catalog(dispatch);
  const load = client.loader({ chatId: "chat-1", projectId: "repo" });
  expect(load.peek?.("mac", "codex")).toBeUndefined();
  await warmModels(
    load,
    "mac",
    ["codex", "claude-code"],
    new AbortController().signal,
  );
  expect(dispatch).toHaveBeenNthCalledWith(1, "mac", {
    plugin: "providers",
    action: "models",
    payload: { id: "codex", chatId: "chat-1" },
  });
  const saved = load.peek?.("mac", "codex");
  if (!saved) throw Error("Models missing after warmup");
  expect(saved[0].id).toBe("example");
  expect(
    await client.loader({ projectId: "repo" })("mac", "codex", false),
  ).toBe(saved);
  expect(
    client.loader({ projectId: "other" }).peek?.("mac", "codex"),
  ).toBeUndefined();
  expect(client.loader().peek?.("mac", "codex")).toBeUndefined();
  expect(load.peek?.("server", "codex")).toBeUndefined();
  expect(dispatch).toHaveBeenCalledTimes(2);
  client.invalidate("mac");
  expect(load.peek?.("mac", "codex")).toBeUndefined();
});

test("opening during warmup joins the request, an aborted queue cannot launch another provider", async () => {
  const response = Promise.withResolvers<Json>();
  const dispatch = mock(async () => response.promise);
  const load = catalog(dispatch).loader();
  const controller = new AbortController();
  const warm = warmModels(
    load,
    "mac",
    ["codex", "claude-code", "pi"],
    controller.signal,
  );
  const picker = load("mac", "codex", false);
  expect(dispatch).toHaveBeenCalledTimes(2);
  controller.abort();
  response.resolve(models);
  await warm;
  expect(load.peek?.("mac", "codex")).toBe(await picker);
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(load.peek?.("mac", "pi")).toBeUndefined();
});

test("the last good catalog survives a slow or failed refresh but expires and cannot cross invalidation", async () => {
  let now = 0;
  const slow = Promise.withResolvers<Json>();
  const invalidated = Promise.withResolvers<Json>();
  const replies: (Json | Promise<Json>)[] = [
    models,
    slow.promise,
    invalidated.promise,
    [{ id: "new" }],
  ];
  const client = new ModelCatalog(
    async () => replies.shift() ?? null,
    undefined,
    () => now,
  );
  const load = client.loader();
  const first = await load("mac", "codex", false);
  now = 60_000;
  const refresh = load("mac", "codex", false);
  expect(load.peek?.("mac", "codex")).toBe(first);
  slow.reject("offline");
  await expect(refresh).rejects.toBe("offline");
  expect(load.peek?.("mac", "codex")).toBe(first);
  now = 600_000;
  expect(load.peek?.("mac", "codex")).toBeUndefined();
  const late = load("mac", "codex", true);
  client.invalidate("mac");
  const latest = await load("mac", "codex", false);
  invalidated.resolve(models);
  await late;
  expect(latest[0].id).toBe("new");
  expect(load.peek?.("mac", "codex")).toBe(latest);
});

test("a broken background provider does not suppress other agents or trigger extra actions", async () => {
  const dispatch = mock(async (_node: string, action: Action) => {
    if ((action.payload as { id: string }).id === "acp") throw "unavailable";
    return models;
  });
  const load = catalog(dispatch).loader();
  await warmModels(
    load,
    "mac",
    ["acp", "codex", "pi"],
    new AbortController().signal,
  );
  expect(load.peek?.("mac", "acp")).toBeUndefined();
  expect(load.peek?.("mac", "pi")?.[0].id).toBe("example");
  expect(dispatch.mock.calls.map(([, action]) => action.action)).toEqual([
    "models",
    "models",
    "models",
  ]);
});
