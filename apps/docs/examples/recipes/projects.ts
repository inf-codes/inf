import type { PluginContext } from "@inf.codes/plugin-sdk/server";

export async function connect(ctx: PluginContext, path: string) {
  const project = await ctx.projects.create({ path });
  const workspace = await ctx.workspaces.attach({
    projectId: project.id,
    path,
  });
  return { project, workspace };
}
