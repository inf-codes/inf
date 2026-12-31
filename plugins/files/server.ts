import {
  definePlugin,
  type Input,
  PluginError,
  text,
} from "@inf.codes/plugin-sdk/server";

function target(input: Input) {
  return { workspaceId: text(input, "workspaceId"), path: text(input, "path") };
}

export default definePlugin((ctx) => {
  ctx.rpc.handle("list", async (input) => {
    const entries = await ctx.files.list({
      workspaceId: text(input, "workspaceId"),
      path:
        input.path === undefined || input.path === ""
          ? undefined
          : text(input, "path"),
    });
    return entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  });
  ctx.rpc.handle("read", (input) => ctx.files.read(target(input)));
  ctx.rpc.handle("write", (input) => {
    if (typeof input.content !== "string")
      throw new PluginError("invalid_params", "Expected text content");
    return ctx.files.write({
      ...target(input),
      content: input.content,
      expectedRevision: text(input, "expectedRevision"),
    });
  });
  ctx.rpc.handle("branch", (input) =>
    ctx.git.branch({ workspaceId: text(input, "workspaceId") }),
  );
  ctx.rpc.handle("status", async (input) => {
    const changes = await ctx.git.status({
      workspaceId: text(input, "workspaceId"),
    });
    return changes.sort((a, b) => a.path.localeCompare(b.path));
  });
  ctx.rpc.handle("diff", async (input) => {
    const file = target(input);
    const tracked = await ctx.git.diff(file);
    if (tracked.diff) return tracked;
    // Git omits new untracked files. Present an addition preview in the same
    // review surface without modifying the index or running an external tool.
    const changes = await ctx.git.status({ workspaceId: file.workspaceId });
    if (!changes.some((row) => row.status === "??" && row.path === file.path))
      return tracked;
    const { content } = await ctx.files.read(file);
    const lines = content.split("\n");
    if (lines.at(-1) === "") lines.pop();
    const header = [
      "--- /dev/null",
      `+++ b/${file.path}`,
      `@@ -0,0 +${lines.length ? 1 : 0},${lines.length} @@`,
    ];
    const body = lines.map((line) => `+${line}`);
    if (content && !content.endsWith("\n"))
      body.push("\\ No newline at end of file");
    return {
      path: file.path,
      diff: [...header, ...body, ""].join("\n"),
    };
  });
});
