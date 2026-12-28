import { expect, test } from "bun:test";
import { codexToolPolicy } from "./codex-automations";

const local = { "features.in_app_local_automation": false };
const scheduler = { id: "fixture-9", runtimeName: "Automations" };
const notes = { id: "notes", runtimeName: "notes" };
const tools = {
  "automations.create": {
    _meta: { connector_id: scheduler.id, connector_name: "automations" },
  },
  automations_update: { _meta: { connectorId: scheduler.id } },
  automations_help: {},
  notes_create: { _meta: { connector_id: notes.id } },
};
const page = { data: [{ name: "codex_apps", tools }] };
const problem = "codex_tools_unavailable";

function transport(...replies: unknown[]) {
  const calls: [string, Record<string, unknown>][] = [];
  return {
    calls,
    request: async (
      method: string,
      params: Record<string, unknown>,
      timeout: number,
    ) => {
      expect(timeout).toBeGreaterThan(0);
      expect(timeout).toBeLessThanOrEqual(3000);
      calls.push([method, params]);
      const result = replies.shift();
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

test("scope cold discovery and verify the actual thread before submitting a turn", async () => {
  const { request, calls } = transport(
    { config: {} },
    { apps: [] },
    {
      data: [{ name: "other", tools: { automations_create: {} } }],
      nextCursor: "next",
    },
    page,
    { apps: [notes, scheduler] },
  );
  const policy = await codexToolPolicy(request, "scoped", "project");
  const rules = policy.config["apps.fixture-9.tools"] as Record<
    string,
    unknown
  >;
  expect(Object.keys(policy.config)).toEqual([
    ...Object.keys(local),
    "apps.fixture-9.tools",
  ]);
  for (const method of [
    "create",
    "_update",
    "fixture-9_create",
    "automations.create",
    "automations/update",
    "automations_update",
  ]) {
    expect(rules[method]).toEqual({ enabled: false });
  }
  expect(
    Object.keys(rules).every((key) => /(?:create|update)$/.test(key)),
  ).toBe(true);
  await policy.verify?.("same");
  expect(calls.map(([name]) => name)).toEqual([
    "config/read",
    "app/installed",
    "mcpServerStatus/list",
    "mcpServerStatus/list",
    "app/installed",
  ]);
  expect(calls[0]?.[1]).toEqual({
    cwd: "project",
    includeLayers: false,
    excludeOrigins: true,
  });
  expect(calls[2]?.[1]).toMatchObject({ serverName: "codex_apps", limit: 100 });
  expect(calls[3]?.[1]).toMatchObject({
    serverName: "codex_apps",
    cursor: "next",
  });
  expect(calls[4]?.[1]).toEqual({ threadId: "same" });
});

test("never enumerate other servers or enable disabled apps", async () => {
  for (const config of [
    { features: { apps: false } },
    { mcp_servers: { codex_apps: { enabled: false } } },
    { apps: { _default: { enabled: false } } },
  ]) {
    const { calls, request } = transport({ config });
    expect(await codexToolPolicy(request, "scoped", "project")).toEqual({
      config: local,
    });
    expect(calls).toHaveLength(1);
  }
  for (const apps of [
    { [scheduler.id]: { enabled: false } },
    { _default: { enabled: false }, notes: { enabled: true } },
  ]) {
    const snapshot = { apps: [notes, scheduler] };
    const { calls, request } = transport(
      { config: { apps } },
      snapshot,
      snapshot,
    );
    const policy = await codexToolPolicy(request, "scoped", "project");
    expect(policy.config).toEqual(local);
    await policy.verify?.("old");
    expect(calls.map(([name]) => name)).toEqual([
      "config/read",
      "app/installed",
      "app/installed",
    ]);
  }
  const { request, calls } = transport(
    { config: {} },
    { apps: [] },
    { apps: [scheduler] },
    { apps: [scheduler] },
  );
  expect(await codexToolPolicy(request, "legacy", "project")).toEqual({
    config: local,
  });
  expect(calls).toHaveLength(0);
  const policy = await codexToolPolicy(request, "installed", "project");
  expect(policy.config["apps.fixture-9.tools"]).toBeDefined();
  await policy.verify?.("old");
  expect(calls[2]).toEqual(["app/installed", { forceRefresh: true }]);
  expect(calls.some(([name]) => name.includes("mcpServerStatus"))).toBe(false);
});

test("unlabelled namespaces on older Apps clients keep unrelated create and update methods", async () => {
  const { request, calls } = transport(
    { config: {} },
    { apps: [{ id: scheduler.id, runtimeName: null }, notes] },
    { apps: [scheduler] },
  );
  const policy = await codexToolPolicy(request, "installed", "project");
  expect(policy.config["apps.notes.tools"]).toBeUndefined();
  const methods = policy.config["apps.fixture-9.tools"] as Record<
    string,
    unknown
  >;
  expect(methods["automations.create"]).toEqual({ enabled: false });
  expect(methods.automations_update).toEqual({ enabled: false });
  expect(methods.create).toBeUndefined();
  expect(methods._update).toBeUndefined();
  await expect(policy.verify?.("same")).rejects.toThrow(problem);
  expect(calls.map(([method]) => method)).toEqual([
    "config/read",
    "app/installed",
    "app/installed",
  ]);
});

test("treat empty connector names like absent names and honor a nonempty alias", async () => {
  for (const meta of [
    {},
    { connector_name: "" },
    { connectorName: "" },
    { connector_name: "  ", connectorName: "automations" },
    { connector_name: "", connectorName: "notes" },
  ]) {
    const tools = {
      automations_create: { _meta: { connector_id: scheduler.id, ...meta } },
    };
    const { request } = transport(
      { config: {} },
      { apps: [] },
      { data: [{ name: "codex_apps", tools }] },
    );
    const policy = await codexToolPolicy(request, "scoped", "project");
    const methods = policy.config["apps.fixture-9.tools"] as Record<
      string,
      unknown
    >;
    if (meta.connectorName === "notes") {
      expect(methods).toBeUndefined();
      continue;
    }
    expect(methods.automations_create).toEqual({ enabled: false });
    expect(methods.automations_update).toEqual({ enabled: false });
    expect(methods.create).toEqual(
      meta.connectorName === "automations" ? { enabled: false } : undefined,
    );
  }
});

test("incomplete tool metadata cannot downgrade an identified scheduler", async () => {
  for (const mode of ["scoped", "installed"] as const) {
    const snapshot = {
      apps: [scheduler, { id: scheduler.id, runtimeName: null }],
    };
    const tools = {
      automations_create: { _meta: { connector_id: scheduler.id } },
    };
    const { request } = transport(
      { config: {} },
      snapshot,
      ...(mode === "scoped" ? [{ data: [{ name: "codex_apps", tools }] }] : []),
      { apps: [scheduler] },
    );
    const policy = await codexToolPolicy(request, mode, "project");
    expect(policy.config["apps.fixture-9.tools"]).toMatchObject({
      create: { enabled: false },
      _update: { enabled: false },
    });
    await policy.verify?.("same");
  }
});

test("reject ambiguous identifiers, partial pages, cycles and catalog failures without leaking details", async () => {
  for (const issue of [
    new Error("private catalog"),
    {
      data: [{ name: "codex_apps", toolsError: "private catalog", tools: {} }],
    },
    { data: [], nextCursor: "again" },
    { nextCursor: "absent" },
    ...["", null, "other.settings", "_default", "__proto__"].map(
      (connector_id) => ({
        data: [
          {
            name: "codex_apps",
            tools: { automations_create: { _meta: { connector_id } } },
          },
        ],
      }),
    ),
  ]) {
    const { request } = transport({ config: {} }, { apps: [] }, issue, issue);
    await expect(codexToolPolicy(request, "scoped", "project")).rejects.toThrow(
      problem,
    );
  }
});

test("reject late, replaced or unavailable catalogs without replaying the turn", async () => {
  for (const snapshot of [
    { apps: [] },
    { apps: [notes] },
    { apps: [{ ...scheduler, id: "previous" }] },
  ]) {
    for (const late of [
      { apps: [scheduler] },
      new Error("deadline"),
      { apps: [] },
    ]) {
      const { request, calls } = transport(
        { config: {} },
        snapshot,
        ...(snapshot.apps.length ? [] : [{ data: [] }]),
        late,
        page,
      );
      const policy = await codexToolPolicy(request, "scoped", "project");
      await expect(policy.verify?.("resume")).rejects.toThrow(problem);
      expect(
        calls.filter(
          ([name, params]) =>
            name === "app/installed" && params.threadId === "resume",
        ),
      ).toHaveLength(1);
    }
  }
});
