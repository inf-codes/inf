import { expect, test } from "bun:test";
import type { AppState, Json, StateSource } from "@inf.codes/plugin-sdk";
import { BranchReader } from "./badges";
import { badge, channel, list, owner, preview, validSlug } from "./model";

function fixture() {
  const installation = {
    status: "enabled",
    digest: null,
    revision: 1,
    writer: "studio",
  };
  const data = {
    node: { id: "studio" },
    settings: { scope: "a".repeat(64) },
    worktrees: { version: 1 },
    plugins: { worktrees: installation },
  };
  const node = { online: true, snapshot: { plugins: data } };
  const state = {
    local: null,
    phoneId: "phone",
    nodes: { studio: node },
    catalog: new Map([["worktrees", installation]]),
  } as unknown as AppState;
  const connection = { generation: 1 };
  const source: StateSource = {
    getSnapshot: () => state,
    subscribe: () => () => {},
    connection: () => connection,
  };
  const target = owner(state, "studio", connection.generation);
  if (!target) throw Error("missing target");
  return { source, target, node, data, installation, connection };
}

test("a reply belongs to one installed version, computer, group and live connection", async () => {
  for (const change of [
    "owner",
    "scope",
    "installation",
    "network",
    "disabled",
    "offline",
  ]) {
    const { source, target, node, data, installation, connection } = fixture();
    const response = Promise.withResolvers<Json>();
    let reads = 0;
    const access = channel(
      source,
      async (id, request) => {
        expect(id).toBe("studio");
        expect(request.payload).toEqual({ address: target.address });
        reads++;
        return response.promise;
      },
      target,
    );
    const pending = access.request("status", {});
    if (change === "owner") data.node.id = "other";
    if (change === "scope") data.settings.scope = "b".repeat(64);
    if (change === "installation") installation.revision++;
    if (change === "network") connection.generation++;
    if (change === "disabled") installation.status = "disabled";
    if (change === "offline") node.online = false;
    response.resolve({ address: target.address });
    await expect(pending).rejects.toThrow("changed");
    await expect(access.request("confirm", {})).rejects.toThrow("changed");
    expect(reads).toBe(1);
  }
  const { source, target } = fixture();
  for (const wrong of [
    { nodeId: "other" },
    { scope: "b".repeat(64) },
    { writer: "other" },
    { revision: 0 },
  ]) {
    const access = channel(
      source,
      async () => ({ address: { ...target.address, ...wrong } }),
      target,
    );
    await expect(access.request("list", {})).rejects.toThrow("changed");
  }
});

test("visible projects share one status request, and late responses cannot overwrite a newer branch", async () => {
  const { source, target } = fixture();
  const calls: ReturnType<typeof Promise.withResolvers<Json>>[] = [];
  const access = channel(
    source,
    async (_, action) => {
      expect(action.action).toBe("status");
      expect(action.payload).toEqual({
        address: target.address,
        projects: ["a", "b"],
      });
      const call = Promise.withResolvers<Json>();
      calls.push(call);
      return call.promise;
    },
    target,
  );
  const seen: unknown[] = [];
  const reader = new BranchReader(access);
  const end = reader.watch("a", (value) => seen.push(value));
  const other = reader.watch("a", (value) => seen.push(value));
  const second = reader.watch("b", () => {});
  reader.watch("hidden", () => {})();
  const frame = () => new Promise((resolve) => setTimeout(resolve, 0));
  await frame();
  expect(calls).toHaveLength(1);
  reader.refresh();
  await frame();
  expect(calls).toHaveLength(2);
  const reply = (branch: string) => ({
    address: target.address,
    rows: { a: { name: "atlas", branch }, b: null },
  });
  calls[1].resolve(reply("review"));
  await frame();
  calls[0].resolve(reply("main"));
  await frame();
  expect(seen).toEqual([
    undefined,
    undefined,
    ...Array(2).fill({ name: "atlas", branch: "review" }),
  ]);
  end();
  other();
  second();
  reader.refresh();
  await frame();
  expect(calls).toHaveLength(2);
});

test("previews must match the selected repository, folder, branch and base commit", () => {
  const row = {
    id: `tree/${"a".repeat(64)}`,
    current: true,
    path: "/demo/atlas",
    branch: "main",
    base: "d".repeat(40),
  };
  const other = {
    ...row,
    id: `tree/${"b".repeat(64)}`,
    current: false,
    path: "/another/atlas",
    branch: "review",
  };
  const catalog = {
    projectId: "studio",
    project: "Atlas",
    trees: [row, other],
  };
  const choices = list(catalog, "studio");
  for (const trees of [
    [row, row],
    [other],
    [row, { ...other, current: true }],
    [{ ...row, path: "relative" }],
  ]) {
    expect(() => list({ ...catalog, trees }, "studio")).toThrow();
  }
  const request = { title: "Work", projectId: "studio", choice: other.id };
  const body = {
    ...request,
    project: "Atlas",
    proof: "e".repeat(48),
    expiresAt: 123,
    chatId: "chat",
    tree: {
      create: false,
      source: row.path,
      path: other.path,
      branch: other.branch,
      base: other.base,
    },
  };
  expect(preview(body, request, choices).folder).toBe(other.path);
  for (const change of [
    { branch: "different" },
    { path: row.path },
    { source: other.path },
    { base: "c".repeat(40) },
    { create: true },
  ]) {
    expect(() =>
      preview({ ...body, tree: { ...body.tree, ...change } }, request, choices),
    ).toThrow();
  }
  const create = { ...request, choice: "new:ui" };
  const tree = {
    ...body.tree,
    create: true,
    branch: "inf/ui",
    path: "/demo/atlas-inf-ui",
  };
  expect(preview({ ...body, ...create, tree }, create, choices).create).toBe(
    true,
  );
  expect(() =>
    preview(
      { ...body, ...create, tree: { ...tree, path: other.path } },
      create,
      choices,
    ),
  ).toThrow();
  for (const slug of ["", "a".repeat(49), "../bad", "-x", "abc def"])
    expect(validSlug(slug)).toBe(false);
  expect(badge({ name: "folder", head: row.base })).toEqual({
    name: "folder",
    head: row.base,
  });
  const invalid: Json[] = [
    null,
    { name: "folder", branch: "" },
    { branch: "main", name: "folder", head: row.base },
  ];
  for (const item of invalid) expect(badge(item)).toBeUndefined();
});
