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
  ctx.rpc.handle("createWorktree", (input) =>
    ctx.workspaces.create({
      projectId: text(input, "projectId"),
      slug: text(input, "slug"),
    }),
  );
  ctx.rpc.handle("chat", (input) =>
    ctx.chats.create({
      operationId: optional(input, "operationId"),
      workspaceId: text(input, "workspaceId"),
      title: optional(input, "title"),
    }),
  );
  ctx.rpc.handle("open", async (input) => {
    const title = optional(input, "title");
    const project =
      input.scratch === true
        ? await ctx.projects.scratch({ name: "Personal" })
        : await create(input);
    const path = input.scratch === true ? project.path : text(input, "path");
    const workspace = await ctx.workspaces.attach({
      projectId: project.id,
      path,
    });
    const chat = await ctx.chats.create({
      operationId: optional(input, "operationId"),
      workspaceId: workspace.id,
      title: title ?? project.name,
    });
    return { project, workspace, chat };
  });
});
