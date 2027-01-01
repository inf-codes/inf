import type {
  PluginContext,
  WorkspacePath,
} from "@inf.codes/plugin-sdk/server";

export async function preview(ctx: PluginContext, file: WorkspacePath) {
  const current = await ctx.files.read(file);
  const changes = await ctx.git.status({ workspaceId: file.workspaceId });
  const changed = changes.some((change) => change.path === file.path);
  return { current, diff: changed ? await ctx.git.diff(file) : null };
}

export async function save(
  ctx: PluginContext,
  file: WorkspacePath,
  revisionShownToUser: string,
  content: string,
) {
  return ctx.files.write({
    ...file,
    content,
    expectedRevision: revisionShownToUser,
  });
}
