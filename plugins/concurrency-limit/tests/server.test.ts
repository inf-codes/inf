import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { migrations } from "../migrations";
import manifest from "../plugin.json";
import dispatch from "../server";

const host = globalThis as {
  __infCall?: (method: string, input: string) => string;
};
const original = host.__infCall;
let db: Database;
let calls: string[];

// Use the real server entry point and migration SQL with an isolated plugin DB.
beforeEach(() => {
  db = new Database(":memory:", { strict: true });
  for (const migration of migrations) {
    for (const sql of migration.sql) db.run(sql);
  }
  calls = [];
  host.__infCall = (method, input) => {
    calls.push(method);
    const { sql, params } = JSON.parse(input);
    const query = db.query(sql);
    if (method === "db.get")
      return JSON.stringify({ ok: true, value: query.get(...params) });
    if (method === "db.run")
      return JSON.stringify({ ok: true, value: query.run(...params) });
    throw Error(`Unexpected host call: ${method}`);
  };
});

afterEach(() => {
  host.__infCall = original;
  db.close();
});

const defaults = { revision: 0, limit: null, overallLimit: null };
const overview = () => dispatch("overview", {});
const configure = (expectedRevision: number, patch: Record<string, unknown>) =>
  dispatch("configure", { expectedRevision, ...patch });
const admit = (
  running: number,
  overallRunning = running,
  availableParallelism = 4,
) =>
  dispatch(manifest.admission.method, {
    nodeId: "alpha",
    running,
    overallRunning,
    availableParallelism,
  });

test("the optional plugin exposes only settings RPCs to the view", () => {
  expect(manifest.id).toBe("inf.concurrency-limit");
  expect(manifest.version).toBe("1.0.1");
  expect(manifest.minAppVersion).toBe("1.3.1");
  expect(manifest.optional).toBe(true);
  expect(manifest.permissions).toEqual(["db.own", "turns.admit"]);
  expect(manifest.admission.method).toBe("admit");
  expect(manifest.methods).toContain(manifest.admission.method);
  expect(manifest.viewPermissions).toEqual([
    "identity.read",
    "rpc:inf.concurrency-limit/overview",
    "rpc:inf.concurrency-limit/configure",
  ]);
});

test("Auto follows the supplied capacity and uses one slot when unknown", async () => {
  expect(await overview()).toEqual(defaults);
  expect(await admit(3, 500)).toEqual({
    allow: true,
    limit: 4,
    overallLimit: null,
  });
  expect(await admit(4)).toEqual({
    allow: false,
    limit: 4,
    overallLimit: null,
  });
  expect(await admit(4, 4, 8)).toEqual({
    allow: true,
    limit: 8,
    overallLimit: null,
  });
  expect(await admit(0, 0, 0)).toEqual({
    allow: true,
    limit: 1,
    overallLimit: null,
  });
  expect(await admit(1, 1, 0)).toEqual({
    allow: false,
    limit: 1,
    overallLimit: null,
  });
  expect(calls).toEqual(Array(6).fill("db.get"));
});

test("the host and overall caps each deny at equality and preserve the other setting on update", async () => {
  expect(await configure(0, { limit: 2 })).toEqual({
    limit: 2,
    overallLimit: null,
    revision: 1,
  });
  expect(await configure(1, { overallLimit: 5 })).toEqual({
    limit: 2,
    overallLimit: 5,
    revision: 2,
  });
  expect(await admit(1, 4, 1)).toEqual({
    allow: true,
    limit: 2,
    overallLimit: 5,
  });
  expect(await admit(2, 3)).toEqual({
    allow: false,
    limit: 2,
    overallLimit: 5,
  });
  expect(await admit(0, 5)).toEqual({
    allow: false,
    limit: 2,
    overallLimit: 5,
  });
  expect(await admit(3, 7)).toEqual({
    allow: false,
    limit: 2,
    overallLimit: 5,
  });
  await configure(2, { limit: null });
  expect(await admit(3, 5)).toEqual({
    allow: false,
    limit: 4,
    overallLimit: 5,
  });
  await configure(3, { overallLimit: null });
  expect(await admit(3, 5)).toEqual({
    allow: true,
    limit: 4,
    overallLimit: null,
  });
  expect(await overview()).toEqual({ ...defaults, revision: 4 });
});

test("invalid inputs cannot clear an override, freeze the queue or overwrite saved settings", async () => {
  const saved = await configure(0, { limit: 1, overallLimit: 10_000 });
  for (const value of [
    0,
    -1,
    1.5,
    10_001,
    Number.MAX_SAFE_INTEGER + 1,
    "2",
    false,
    {},
    [],
    undefined,
  ]) {
    for (const field of ["limit", "overallLimit"]) {
      await expect(configure(1, { [field]: value })).rejects.toMatchObject({
        code: "invalid_params",
      });
    }
  }
  for (const patch of [
    {},
    { limit: null, extra: true },
    { limit: 1, expectedRevision: -1 },
  ]) {
    await expect(configure(1, patch)).rejects.toMatchObject({
      code: "invalid_params",
    });
  }
  expect(await overview()).toEqual(saved);
  expect(calls.filter((name) => name === "db.run")).toHaveLength(1);
});

test("concurrent saves cannot both claim a revision and a no-op does not write", async () => {
  expect(await configure(0, { limit: null })).toEqual(defaults);
  expect(calls).not.toContain("db.run");
  const results = await Promise.allSettled([
    configure(0, { limit: 3 }),
    configure(0, { limit: 6 }),
  ]);
  const saved = await overview();
  expect(results.filter((item) => item.status === "fulfilled")).toEqual([
    { status: "fulfilled", value: saved },
  ]);
  expect(results.find((item) => item.status === "rejected")).toMatchObject({
    reason: { code: "revision_conflict" },
  });
  expect(saved).toMatchObject({ revision: 1 });
  await expect(configure(0, { limit: null })).rejects.toMatchObject({
    code: "revision_conflict",
  });
  expect(await overview()).toEqual(saved);
});

test("malformed admission counts and node IDs never reach storage", async () => {
  const valid = {
    nodeId: "host",
    running: 1,
    overallRunning: 1,
    availableParallelism: 2,
  };
  for (const patch of [
    { running: -1 },
    { overallRunning: 1.1 },
    { nodeId: " " },
    { running: "0" },
    { availableParallelism: null },
  ]) {
    await expect(
      dispatch("admit", { ...valid, ...patch }),
    ).rejects.toMatchObject({ code: "invalid_params" });
  }
  expect(calls).toEqual([]);
});
