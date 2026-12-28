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
  const listeners = new Set<() => void>();
  const source: StateSource = {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connection: () => connection,
  };
  const target = owner(state, "studio", connection.generation);
  if (!target) throw Error("missing target");
  function publish() {
    for (const listener of listeners) listener();
  }
  return { source, target, node, data, installation, connection, publish };
}

test("only scoped lookup IDs survive a reconnect, without paths or mutation proofs", () => {
  const { source, target, node, data, connection, installation, publish } =
    fixture();
  const dispatch = async () => {
    throw Error("No replay");
  };
  const first = channel(source, dispatch, target);
  const review = {
    receipt: "1".repeat(64),
    chatId: "chat",
    proof: "private",
    path: "/demo/tree",
  };
  first.remember("project", review);
  node.online = false;
  publish();
  connection.generation++;
  node.online = true;
  publish();
  const read = () => {
    const now = owner(source.getSnapshot(), "studio", connection.generation);
    if (!now) throw Error("missing target");
    return channel(source, dispatch, now);
  };
  expect(first.pending("project")).toEqual([]);
  expect(() => first.remember("project", review)).toThrow("changed");
  const current = read();
  expect(current.pending("project")).toEqual([
    { chatId: "chat", receipt: review.receipt },
  ]);
  expect(current.pending("other")).toEqual([]);
  const separate = owner(source.getSnapshot(), "studio", connection.generation);
  if (!separate) throw Error("missing target");
  expect(channel({ ...source }, dispatch, separate).pending("project")).toEqual(
    [],
  );
  const second = { receipt: "2".repeat(64), chatId: "other" };
  current.remember("project", second);
  expect(current.pending("project")).toHaveLength(2);
  current.forget(second);
  expect(current.pending("project")[0].chatId).toBe("chat");
  data.settings.scope = "b".repeat(64);
  publish();
  expect(read().pending("project")).toEqual([]);
  data.settings.scope = "a".repeat(64);
  publish();
  expect(read().pending("project")).toEqual([]);
  current.remember("project", review);
  node.online = false;
  data.settings.scope = "b".repeat(64);
  publish();
  node.online = true;
  data.settings.scope = "a".repeat(64);
  publish();
  expect(read().pending("project")).toEqual([]);
  current.remember("project", review);
  installation.status = "disabled";
  publish();
  installation.status = "enabled";
  publish();
  expect(read().pending("project")).toEqual([]);
});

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

test("a search keeps filtered rows subscribed, batches cold copies and rejects stale owners", async () => {
  const { source, target, data, connection } = fixture();
  const batches: string[][] = [];
  const replies: ReturnType<typeof Promise.withResolvers<Json>>[] = [];
  const reader = new BranchReader(
    channel(
      source,
      async (_, action) => {
        const request = action.payload as { projects: string[] };
        batches.push(request.projects);
        const reply = Promise.withResolvers<Json>();
        replies.push(reply);
        return reply.promise;
      },
      target,
    ),
  );
  const frame = () => new Promise((resolve) => setTimeout(resolve, 0));
  const answer = (branch: string) => ({
    address: target.address,
    rows: { base: { name: "atlas", branch } },
  });
  const hide = reader.watch("base", () => {});
  await frame();
  replies[0].resolve(answer("main"));
  await frame();

  const seen: unknown[] = [];
  const stop = reader.watch(
    "base",
    (value, loaded) => {
      if (loaded) seen.push(value);
    },
    true,
  );
  hide();
  const pending = new Set<string>();
  const copies = Array.from({ length: 64 }, (_, i) => {
    const id = `copy-${i}`;
    pending.add(id);
    return reader.watch(id, (_, loaded) => {
      if (loaded) pending.delete(id);
    });
  });
  await frame();
  expect(batches.map((batch) => batch.length)).toEqual([1, 64, 1]);
  expect(new Set(batches.slice(1).flat()).size).toBe(65);
  replies[1].resolve(answer("design"));
  replies[2].resolve(answer("design"));
  await frame();
  expect(pending.size).toBe(0);
  expect(seen).toEqual([
    { name: "atlas", branch: "main" },
    { name: "atlas", branch: "design" },
  ]);
  for (const end of copies) end();
  // Repeatedly rendering and filtering out the same match is read-free.
  for (let i = 0; i < 3; i++) {
    reader.watch("base", () => {})();
    await frame();
  }
  expect(batches).toHaveLength(3);
  reader.refresh();
  await frame();
  connection.generation++;
  data.settings.scope = "b".repeat(64);
  replies[3].resolve(answer("private"));
  await frame();
  expect(seen.at(-1)).toBeUndefined();
  stop();
  reader.refresh();
  await frame();
  expect(batches).toHaveLength(4);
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
    receipt: "f".repeat(64),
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
