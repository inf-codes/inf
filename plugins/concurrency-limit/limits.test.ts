import { expect, mock, test } from "bun:test";
import { type Json, mergeState } from "@inf.codes/plugin-sdk";
import { official } from "../index";
import { concurrencyCommand } from "./cli";
import plugin from "./index";
import { parseLimit, pluginId, readSettings } from "./limits";
import { limitsView } from "./model";

const config = {
  revision: 3,
  writer: "a",
  globalLimit: 5,
  maxRunning: 16,
  hostOverrides: [{ hostId: "b", limit: 0 }],
};

test("the built-in settings page and its RPCs ship enabled and can be switched off", () => {
  const entry = official.find(({ manifest }) => manifest.id === pluginId);
  expect(entry).toMatchObject({
    digest: null,
    status: "enabled",
    required: false,
    manifest: { slot: null, methods: ["configuration", "update"] },
  });
  expect(plugin).toMatchObject({ id: pluginId, optional: true });
  expect(plugin.settings.map(({ id }) => id)).toEqual(["configuration"]);
});

test("limits are whole decimal numbers and a zero override survives decoding", () => {
  expect(parseLimit("0")).toBe(0);
  expect(parseLimit("10000")).toBe(10_000);
  for (const value of ["", " ", "2.5", "-1", "+2", "1e2", "0xF", "10001"])
    expect(parseLimit(value)).toBeUndefined();
  expect(readSettings(config)?.overrides.get("b")).toBe(0);
  for (const patch of [
    { revision: -1 },
    { globalLimit: false },
    { hostOverrides: [...config.hostOverrides, ...config.hostOverrides] },
    { hostOverrides: [{ hostId: "a", limit: -1 }] },
    { hostOverrides: [{ hostId: "", limit: 1 }] },
  ])
    expect(readSettings({ ...config, ...patch })).toBeUndefined();
});

test("the newest group settings control every row, even across a disconnect", () => {
  const node = (online: boolean, revision: number, data: Json) => ({
    online,
    snapshot: {
      revision,
      plugins: {
        [pluginId]: data,
        providers: {
          turns: {
            done: { status: "completed" },
            active: { status: "running" },
            question: { status: "waiting" },
            stop: { status: "cancelling" },
            fork: { status: "running", forkOf: "active" },
            next: { status: "queued" },
          },
        },
      },
    },
  });
  const machines = (revision: number) =>
    mergeState({
      local: null,
      nodes: {
        b: node(true, 101, { ...config, revision, availableParallelism: 4 }),
        a: node(false, 4, { ...config, availableParallelism: 32 }),
        c: { online: false, snapshot: null },
      },
    });
  const stale = limitsView(machines(2));
  expect(stale?.target).toBeUndefined();
  expect(stale?.coordinator).toBe("a");
  expect(stale?.hosts).toMatchObject([
    { id: "a", capacity: 32, effective: 16, online: false },
    { id: "b", override: 0, effective: 0, running: 3, queued: 1 },
    { id: "c", capacity: null, effective: 1 },
  ]);
  expect(limitsView(machines(3))?.target).toBe("b");
  expect(limitsView(mergeState({ local: null, nodes: {} }))).toBeUndefined();
});

test("the saved number, local ceiling and last offline limit stay distinct", () => {
  const state = mergeState({
    local: "a",
    nodes: {
      a: {
        online: true,
        snapshot: {
          revision: 1,
          plugins: { [pluginId]: { ...config, availableParallelism: 8 } },
        },
      },
      b: {
        online: false,
        snapshot: {
          revision: 7,
          plugins: { [pluginId]: { ...config, availableParallelism: 4 } },
        },
      },
    },
  });
  const update = (limit: number | null) => {
    const next = readSettings({
      ...config,
      revision: 4,
      globalLimit: 1,
      hostOverrides: limit === null ? [] : [{ hostId: "b", limit }],
    });
    if (!next) throw Error("Invalid fixture");
    return limitsView(state, { id: "a", config: next });
  };
  const manual = update(10_000);
  expect(manual?.config.globalLimit).toBe(1);
  expect(manual?.hosts).toMatchObject([
    { id: "a", effective: 8, override: null },
    { id: "b", effective: 16, override: 10_000, lastEffective: 0 },
  ]);
  expect(update(null)?.hosts[1]).toMatchObject({
    effective: 4,
    override: null,
    lastEffective: 0,
  });
});

test("the CLI reads status and edits just the requested limit on the selected node", async () => {
  const row = {
    id: "b",
    status: "connected",
    availableParallelism: 4,
    override: 0,
    effectiveLimit: 0,
    running: 1,
    queued: 2,
  };
  const call = mock(async (): Promise<Json> => ({ ...config, hosts: [row] }));
  expect(await concurrencyCommand(call, ["status"])).toContain("2 queued");
  expect(await concurrencyCommand(call, ["global"])).toBe("5");
  expect(
    JSON.parse(await concurrencyCommand(call, ["host", "b"], { json: true })),
  ).toEqual(row);
  expect(call).toHaveBeenLastCalledWith(
    pluginId,
    "configuration",
    null,
    undefined,
  );
  for (const [args, payload] of [
    [["global", "0"], { globalLimit: 0 }],
    [["global", "unlimited"], { globalLimit: null }],
    [["host", "b", "auto"], { hostId: "b", limit: null }],
    [["host", "b", "10000"], { hostId: "b", limit: 10_000 }],
  ] as const) {
    await concurrencyCommand(call, [...args], { target: "a" });
    expect(call).toHaveBeenLastCalledWith(pluginId, "update", payload, "a");
  }
  call.mockClear();
  for (const args of [
    ["status", "1"],
    ["global", "auto"],
    ["global", "1e3"],
    ["host"],
    ["host", "bad id"],
    ["host", "b", "unlimited"],
    ["host", "b", "0", "extra"],
  ])
    await expect(concurrencyCommand(call, args)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
});
