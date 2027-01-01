import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { Client } from "@inf.codes/ui-runtime";
import type { Change, Patch, Status } from "../contract";
import { migrations } from "../migrations";
import manifest from "../plugin.json";
import git from "../server";
import { getReview } from "./fixture";

const host = globalThis as {
  __infCall?: (method: string, value: string) => string;
};
const original = host.__infCall;
let db: Database;
afterEach(() => {
  host.__infCall = original;
  db?.close();
});

const workspaceId = "worktree";
const path = "src/review's notes.ts";
const file = { workspaceId, path };
const commit = "ab".repeat(20);
const history = {
  branches: ["main", "topic"],
  commits: [{ id: commit, subject: "Rename a module" }],
};

function setup(changes: Change[] = [{ path, status: "??" }]) {
  db = new Database(":memory:", { strict: true });
  for (const migration of migrations) {
    for (const sql of migration.sql) db.run(sql);
  }
  const calls: { method: string; input: Record<string, unknown> }[] = [];
  const source = {
    local: "@@ -0,0 +1 @@\n+A\n",
    historical: "@@ -1 +1 @@\n-A\n+B\n",
  };
  host.__infCall = (method, raw) => {
    const input = JSON.parse(raw);
    calls.push({ method, input });
    let value: unknown;
    switch (method) {
      case "git.status":
        value = changes;
        break;
      case "git.branch":
        value = { branch: "topic" };
        break;
      case "git.history":
        value = history;
        break;
      case "git.diff":
        value = { path: input.path, diff: source.historical };
        break;
      case "rpc.call":
        expect(input.plugin).toBe("inf.files");
        expect(input.method).toBe("diff");
        expect(manifest.permissions).toContain(
          `rpc:${input.plugin}/${input.method}`,
        );
        value = { path: input.params.path, diff: source.local };
        break;
      case "db.all":
      case "db.run":
        expect(input.params.length).toBeLessThanOrEqual(256);
        value =
          method === "db.all"
            ? db.query(input.sql).all(...input.params)
            : db.query(input.sql).run(...input.params);
        break;
      default:
        throw Error(`Unexpected host operation ${method}`);
    }
    return JSON.stringify({ ok: true, value });
  };
  return { calls, source };
}

test("manifest limits the server to Git reads, the Files preview and its SQLite tables", () => {
  expect(manifest).toMatchObject({
    id: "inf.git",
    name: "Git",
    version: "1.0.3",
    minAppVersion: "1.3.0",
    optional: true,
  });
  expect(manifest.permissions).toEqual([
    "git.read",
    "rpc:inf.files/diff",
    "db.own",
  ]);
  expect(Object.keys(manifest.schemas)).toEqual(manifest.methods);
  for (const [name, schema] of Object.entries(manifest.schemas)) {
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toContain("workspaceId");
    expect(manifest.viewPermissions).toContain(`rpc:inf.git/${name}`);
  }
});

test("status sorts paths, requests local stats, preserves partial stage and never fetches patches for counters", async () => {
  const { calls } = setup([
    { path: "z.txt", status: "MM", additions: 2, deletions: 1 },
    { path: "a.txt", status: "??" },
  ]);
  const result = (await git("status", { workspaceId })) as Status;
  expect(result.branch).toBe("topic");
  expect(result.files).toMatchObject([
    { path: "a.txt", status: "??" },
    { path: "z.txt", status: "MM", additions: 2, deletions: 1 },
  ]);
  expect(calls.map((c) => c.method)).toEqual([
    "git.status",
    "git.branch",
    "db.all",
  ]);
  expect(calls[0].input).toEqual({ workspaceId, stats: true });
});

test("status pages SQLite reads for a full worktree and skips them when clean", async () => {
  const changes = Array.from({ length: 512 }, (_, i) => ({
    path: `src/${i}.ts`,
    status: " M",
  }));
  const { calls } = setup(changes);
  const all = (await git("status", { workspaceId })) as Status;
  expect(all.files).toHaveLength(512);
  expect(calls.filter((call) => call.method === "db.all")).toHaveLength(3);
  changes.length = 0;
  expect(await git("status", { workspaceId })).toEqual({
    branch: "topic",
    files: [],
  });
  expect(calls.filter((call) => call.method === "db.all")).toHaveLength(3);
});

test("Files supplies working patches. Commits and branches use only typed history reads", async () => {
  const { calls, source } = setup();
  expect(await git("history", { workspaceId })).toEqual(history);
  expect(await git("diff", file)).toMatchObject({ path, diff: source.local });
  expect(calls.at(-1)).toEqual({
    method: "rpc.call",
    input: { plugin: "inf.files", method: "diff", params: file },
  });
  expect(
    await git("diff", { ...file, commit: commit.toUpperCase() }),
  ).toMatchObject({ path, diff: source.historical });
  expect(calls.at(-1)).toEqual({
    method: "git.diff",
    input: { ...file, commit },
  });
  source.historical = "";
  expect(await git("diff", { ...file, base: "release/next" })).toMatchObject({
    path,
    diff: "",
  });
  expect(calls.at(-1)).toEqual({
    method: "git.diff",
    input: { ...file, base: "release/next" },
  });
  await git("status", { workspaceId, base: "main" });
  expect(calls.filter((c) => c.method === "git.status")[0].input).toEqual({
    workspaceId,
    base: "main",
  });
  expect(calls.filter((c) => c.method === "rpc.call")).toHaveLength(1);
});

test("malformed or ambiguous targets fail before any host call", async () => {
  const { calls } = setup();
  for (const target of [
    { commit: "HEAD" },
    { commit: "a".repeat(48) },
    { commit: "xyz" },
    { base: "HEAD~1" },
    { base: "--stat" },
    { base: "main", commit },
  ]) {
    await expect(git("diff", { ...file, ...target })).rejects.toMatchObject({
      code: "invalid_params",
    });
  }
  expect(calls).toHaveLength(0);
});

test("the review session routes comparisons, validation and marks through declared RPCs", async () => {
  const { source } = setup();
  const client = new Client(async (op, call) => {
    expect(op).toBe("plugin.call");
    expect(call.plugin).toBe(manifest.id);
    const method = call.method as keyof typeof manifest.schemas;
    expect(manifest.viewPermissions).toContain(`rpc:${manifest.id}/${method}`);
    const schema = manifest.schemas[method];
    const params = call.params as Record<string, unknown>;
    for (const key of Object.keys(params))
      expect(Object.hasOwn(schema.properties, key)).toBe(true);
    for (const key of schema.required)
      expect(Object.hasOwn(params, key)).toBe(true);
    return git(method, params);
  });
  const review = getReview(client, workspaceId);
  const stop = review.subscribe(() => {});
  const { commits } = await review.history();
  const target = { commit: commits[0].id };
  review.open(target, path);
  const patch = await review.patch(target, path);
  expect(patch.diff).toBe(source.historical);
  await review.mark(target, path, patch.revision, true);
  const marked = await review.status(target);
  expect(marked.files[0].saved).toBe(
    (await review.check(target, path)).revision,
  );
  expect((await review.status({})).files[0].saved).toBeUndefined();
  expect(review.snapshot()).toMatchObject({ path, target });
  stop();
});

test("Viewed is scoped per workspace, target, path and exact reviewed patch", async () => {
  const { source } = setup();
  const saved = async (target: Record<string, string> = {}) =>
    ((await git("status", { workspaceId, ...target })) as Status).files[0]
      .saved;
  const { revision } = (await git("diff", file)) as Patch;
  expect(await git("diff", { ...file, revisionOnly: true })).toEqual({
    revision,
  });
  await git("viewed", { ...file, revision, viewed: true });
  expect(await saved()).toBe(revision);
  expect(await saved({ workspaceId: "other" })).toBeUndefined();
  expect(await saved({ base: "main" })).toBeUndefined();
  expect(await saved({ commit })).toBeUndefined();
  const historical = (await git("diff", { ...file, commit })) as Patch;
  await git("viewed", {
    ...file,
    commit,
    revision: historical.revision,
    viewed: true,
  });
  expect(await saved({ commit })).toBe(historical.revision);
  expect(await saved({ base: "main" })).toBeUndefined();

  source.local = source.local.replace("+A", "+B");
  const changed = (await git("diff", file)) as Patch;
  expect(changed.revision).not.toBe(revision);
  await expect(
    git("viewed", { ...file, revision, viewed: true }),
  ).rejects.toMatchObject({ code: "revision_conflict" });
  await git("viewed", { ...file, revision: changed.revision, viewed: true });
  await git("viewed", { ...file, revision, viewed: false });
  expect(await saved()).toBe(changed.revision);
  await git("viewed", { ...file, revision: changed.revision, viewed: false });
  expect(await saved()).toBeUndefined();
  expect(await saved({ commit })).toBe(historical.revision);
  expect(db.query("SELECT * FROM viewed").all()).toEqual([
    {
      workspace: workspaceId,
      target: `commit:${commit}`,
      path,
      revision: historical.revision,
    },
  ]);
});
