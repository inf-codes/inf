import {
  definePlugin,
  type GitDiff,
  type Input,
  type PluginContext,
  PluginError,
  text,
} from "@inf.codes/plugin-sdk/server";
import { type Patch, type Status, type Target, targetKey } from "./contract.ts";

function scope(input: Input): Target & { workspaceId: string } {
  const workspaceId = text(input, "workspaceId");
  if (input.commit !== undefined) {
    const commit = text(input, "commit").toLowerCase();
    if (
      input.base !== undefined ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)
    )
      throw new PluginError(
        "invalid_params",
        "Choose one commit from history.",
      );
    return { workspaceId, commit };
  }
  if (input.base === undefined) return { workspaceId };
  const base = text(input, "base");
  if (base.startsWith("-") || /[\s\p{Cc}~^:?*\\[]|\.\.|@\{/u.test(base))
    throw new PluginError("invalid_params", "Choose a branch to compare.");
  return { workspaceId, base };
}

// A change detector, never an authorization token. The host JS runtime has no
// Web Crypto. Include the whole patch so same-sized edits also reopen review.
function revision(diff: string) {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = 0; i < diff.length; i++) {
    const c = diff.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) ^ c;
  }
  return `${diff.length}-${a >>> 0}-${b >>> 0}`;
}

async function patch(
  ctx: PluginContext,
  target: ReturnType<typeof scope>,
  path: string,
): Promise<Patch> {
  const params = { ...target, path };
  // Files owns the UTF-8 addition preview for untracked files. Historical
  // targets must never fall back to today's working tree.
  const result =
    target.commit || target.base
      ? await ctx.git.diff(params)
      : await ctx.rpc.call<GitDiff>({
          plugin: "inf.files",
          method: "diff",
          params,
        });
  if (result.path !== path || typeof result.diff !== "string")
    throw new PluginError(
      "invalid_response",
      "Could not read the selected file.",
    );
  return { path, diff: result.diff, revision: revision(result.diff) };
}

async function status(ctx: PluginContext, input: Input): Promise<Status> {
  const target = scope(input);
  const changes = await ctx.git.status(
    target.base || target.commit ? target : { ...target, stats: true },
  );
  const { branch } = await ctx.git.branch({ workspaceId: target.workspaceId });
  const marks = new Map<string, string>();
  // Limit each read to current paths and stay under Core's 256 SQL parameters.
  for (let i = 0; i < changes.length; i += 240) {
    const paths = changes.slice(i, i + 240).map((file) => file.path);
    const rows = await ctx.db.all<{ path: string; revision: string }>({
      sql: `SELECT path,revision FROM viewed WHERE workspace=? AND target=? AND path IN (${paths.map(() => "?").join(",")})`,
      params: [target.workspaceId, targetKey(target), ...paths],
    });
    for (const row of rows) marks.set(row.path, row.revision);
  }
  const files = changes
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((file) => ({ ...file, saved: marks.get(file.path) }));
  return { branch, files };
}

export default definePlugin((ctx) => {
  ctx.rpc.handle("status", (input) => status(ctx, input));
  ctx.rpc.handle("history", (input) =>
    ctx.git.history({ workspaceId: text(input, "workspaceId") }),
  );
  ctx.rpc.handle("diff", async (input) => {
    const result = await patch(ctx, scope(input), text(input, "path"));
    return input.revisionOnly ? { revision: result.revision } : result;
  });
  ctx.rpc.handle("viewed", async (input) => {
    const target = scope(input);
    const path = text(input, "path");
    const expected = text(input, "revision");
    if (typeof input.viewed !== "boolean")
      throw new PluginError("invalid_params", "Expected a Viewed flag.");
    const params = [target.workspaceId, targetKey(target), path, expected];
    if (input.viewed) {
      const current = await patch(ctx, target, path);
      if (!current.diff || current.revision !== expected)
        throw new PluginError(
          "revision_conflict",
          "This file changed. Refresh before marking it viewed.",
        );
      await ctx.db.run({
        sql: `INSERT INTO viewed(workspace,target,path,revision) VALUES(?,?,?,?)
          ON CONFLICT(workspace,target,path) DO UPDATE SET revision=excluded.revision`,
        params,
      });
    } else {
      // A late clear from another device cannot erase a newer review.
      await ctx.db.run({
        sql: "DELETE FROM viewed WHERE workspace=? AND target=? AND path=? AND revision=?",
        params,
      });
    }
    return { viewed: input.viewed };
  });
});
