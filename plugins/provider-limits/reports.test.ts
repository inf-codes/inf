import { expect, test } from "bun:test";
import type { Dispatch, Json } from "@inf.codes/plugin-sdk";
import { reconcileReports, reportsFor } from "./reports";

test("a group switch retires queued usage reads even after switching back", async () => {
  const gate = Promise.withResolvers<void>();
  const calls: string[] = [];
  const dispatch: Dispatch = async (_, { payload }) => {
    calls.push((payload as { id: string }).id);
    await gate.promise;
    return { supported: false };
  };
  const reports = (group: string) =>
    reportsFor(dispatch, "one", "codex,claude,other", 1, group);
  const first = reports("a");
  const pending = first.load();
  expect(reports("b")).not.toBe(first);
  const restored = reports("a");
  expect(restored).not.toBe(first);
  gate.resolve();
  await pending;
  expect(calls).toEqual(["codex", "claude"]);
  expect(first.snapshot().loading).toBe(false);
  expect(first.snapshot().reports.size).toBe(0);
  expect(restored.snapshot().reports.size).toBe(0);
  await restored.load();
  expect(restored.snapshot().reports.size).toBe(3);
});

test("old queues stop even for a server outside the active limits panel", async () => {
  const gate = Promise.withResolvers<void>();
  const calls: string[] = [];
  const dispatch: Dispatch = async (node) => {
    calls.push(node);
    await gate.promise;
    return { supported: false };
  };
  const visible = reportsFor(dispatch, "desktop", "codex", 1, "a");
  const other = reportsFor(dispatch, "laptop", "codex,claude,other", 1, "a");
  const pending = other.load();
  reconcileReports(dispatch, (node) => (node === "desktop" ? "a" : "b"));
  gate.resolve();
  await pending;
  expect(calls).toEqual(["laptop", "laptop"]);
  expect(other.snapshot().reports.size).toBe(0);
  expect(reportsFor(dispatch, "desktop", "codex", 1, "a")).toBe(visible);
  expect(reportsFor(dispatch, "laptop", "codex,claude,other", 1, "a")).not.toBe(
    other,
  );
});

test("preload shares in-flight work, isolates failures and limits concurrent requests", async () => {
  const gate = Promise.withResolvers<void>();
  const calls: string[] = [];
  const dispatch: Dispatch = async (_, { payload }): Promise<Json> => {
    const { id } = payload as { id: string };
    calls.push(id);
    await gate.promise;
    if (id === "claude") throw new Error("offline");
    if (id === "other") return { supported: false };
    return { supported: true, usage: { status: "ok", windows: [] } };
  };
  const ids = "codex,claude,other";
  const batch = reportsFor(dispatch, "one", ids, 1);
  const pending = batch.load();
  await reportsFor(dispatch, "one", ids, 1).load();
  expect(calls).toEqual(["codex", "claude"]);
  expect(batch.snapshot().loading).toBe(true);
  gate.resolve();
  await pending;
  expect(batch.snapshot().loading).toBe(false);
  const { reports } = batch.snapshot();
  expect(reports.get("codex")?.kind).toBe("usage");
  expect(reports.get("claude")?.kind).toBe("failed");
  expect(reports.get("other")?.kind).toBe("unsupported");
  await batch.load();
  expect(calls).toHaveLength(3);
  await batch.load(true);
  expect(calls).toHaveLength(6);
  expect(reportsFor(dispatch, "two", ids, 1).snapshot().reports.size).toBe(0);
  expect(reportsFor(dispatch, "one", ids, 2)).not.toBe(batch);
  expect(reportsFor(dispatch, "one", "codex", 2).snapshot().reports.size).toBe(
    0,
  );
});
