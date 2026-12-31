import { definePlugin, type Input, text } from "@inf.codes/plugin-sdk/server";

const optional = (input: Input, key: string) =>
  input[key] === undefined ? undefined : text(input, key);

export default definePlugin((ctx) => {
  const create = (input: Input) =>
    ctx.projects.create({
      path: text(input, "path"),
      name: optional(input, "name"),
    });
  ctx.rpc.handle("create", create);
  ctx.rpc.handle("attach", (input) =>
    ctx.workspaces.attach({
      projectId: text(input, "projectId"),
      path: text(input, "path"),
    }),
  );
  ctx.rpc.handle("chat", (input) =>
    ctx.chats.create({
      workspaceId: text(input, "workspaceId"),
      title: optional(input, "title"),
    }),
  );
  ctx.rpc.handle("open", async (input) => {
    const path = text(input, "path");
    const title = optional(input, "title");
    const project = await create(input);
    const workspace = await ctx.workspaces.attach({
      projectId: project.id,
      path,
    });
    const chat = await ctx.chats.create({
      workspaceId: workspace.id,
      title: title ?? project.name,
    });
    return { project, workspace, chat };
  });
});
