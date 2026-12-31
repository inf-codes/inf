import type { PluginContext, Workspace } from "@inf.codes/plugin-sdk/server";
import { fail } from "./graphql.ts";
import { type ProjectRepo, validRepo } from "./model.ts";

export async function origin(ctx: PluginContext, workspaceId: string) {
  // One stale checkout must not hide projects that can still be opened.
  const remote = await ctx.git.origin({ workspaceId }).catch(() => null);
  return remote &&
    (remote.host === "github.com" || remote.host === "ssh.github.com") &&
    validRepo(remote.path)
    ? remote.path
    : null;
}

export async function projects(ctx: PluginContext) {
  const projects: ProjectRepo[] = [];
  const roots = new Map((await ctx.workspaces.list()).map((w) => [w.path, w]));
  for (const { id, name, path } of await ctx.projects.list()) {
    const root = roots.get(path);
    if (root?.projectId !== id) continue;
    const repo = await origin(ctx, root.id);
    if (repo) projects.push({ id, name, path, workspaceId: root.id, repo });
  }
  return { projects };
}

export async function requireProjects(ctx: PluginContext, names: string[]) {
  const local = new Map<string, ProjectRepo[]>();
  for (const project of (await projects(ctx)).projects) {
    const key = project.repo.toLowerCase();
    const entries = local.get(key) ?? [];
    entries.push(project);
    local.set(key, entries);
  }
  return [...new Set(names.map((name) => name.toLowerCase()))].map(
    (key) =>
      local.get(key) ??
      fail(
        "This repository is no longer linked to an Inf project. Refresh GitHub.",
        "github_project",
      ),
  );
}

export async function checkouts(ctx: PluginContext, repo: string) {
  const [linked] = await requireProjects(ctx, [repo]);
  const workspaces: Pick<Workspace, "id" | "path">[] = [];
  const roots = new Map(
    linked.map((project) => [project.id, project.workspaceId]),
  );
  for (const { id, path, projectId } of await ctx.workspaces.list()) {
    if (!roots.has(projectId)) continue;
    if (
      roots.get(projectId) === id ||
      (await origin(ctx, id))?.toLowerCase() === repo.toLowerCase()
    ) {
      workspaces.push({ id, path });
    }
  }
  return workspaces;
}
