import {
  definePlugin,
  type Input,
  type PluginContext,
  type ToolRequest,
  text,
} from "@inf.codes/plugin-sdk/server";
import { type Access, catalog, get, list, write } from "./store.ts";
import { editable, invalid, only } from "./validate.ts";

const settingsOrigin = { sourceChatId: null, sourceTurnId: null };
const updateFields = ["id", "expectedVersion", "reason"];
const reads = ["query", "offset"];
const creation = ["name", "reason", ...editable];

// Settings can explicitly select a project on this computer. The agent
// receives no project selector and must never fall back to a global write.
function scope(
  value: unknown,
  projectId: string | null,
  writing: boolean,
): Access {
  if (value === "global") return { projectId: null, global: true };
  if (value === "project") {
    if (!projectId) invalid("Project memory requires a project.");
    return { projectId, global: false };
  }
  if (!writing && (value === undefined || value === "all"))
    return { projectId, global: true };
  invalid("Choose project or global scope.");
}

async function toolCall(ctx: PluginContext, tool: ToolRequest) {
  const { action, scope: requested, ...input } = tool.arguments;
  const writing =
    action === "add" || action === "update" || action === "forget";
  let projectId: string | null = null;
  if (requested !== "global") {
    const chat = await ctx.chats.get({ chatId: tool.chatId });
    const spaces = await ctx.workspaces.list();
    projectId =
      spaces.find((space) => space.id === chat.workspaceId)?.projectId ?? null;
  }
  const access = scope(requested, projectId, writing);
  switch (action) {
    case "catalog":
    case "search":
      only(input, action === "catalog" ? ["offset"] : reads);
      if (action === "search") text(input, "query");
      return list(ctx.db, access, input);
    case "get":
      only(input, ["id", "version"]);
      return get(ctx.db, access, input);
    case "history":
      only(input, ["id", "offset"]);
      return list(ctx.db, access, input, true);
    case "add":
    case "update":
    case "forget": {
      only(
        input,
        action === "add"
          ? creation
          : action === "forget"
            ? updateFields
            : [...updateFields, ...editable],
      );
      const result = await write(ctx.db, access, action, input, {
        sourceChatId: tool.chatId,
        sourceTurnId: tool.turnId,
      });
      return tool.fallback
        ? `Memory “${result.name}” ${result.status} (${result.scope}, v${result.version}).`
        : result;
    }
    default:
      invalid("Unknown memory action.");
  }
}

async function save(ctx: PluginContext, input: Input) {
  if (input.id !== undefined) {
    only(input, [...updateFields, ...editable]);
    return write(ctx.db, "settings", "update", input, settingsOrigin);
  }
  only(input, ["scope", "projectId", ...creation]);
  let projectId: string | null = null;
  if (input.scope === "project") {
    projectId = text(input, "projectId");
    if (
      !(await ctx.projects.list()).some((project) => project.id === projectId)
    )
      invalid("Choose a project on this computer.");
  } else if (input.projectId !== undefined) {
    invalid("Only project memories can specify a project.");
  }
  return write(
    ctx.db,
    scope(input.scope, projectId, true),
    "add",
    input,
    settingsOrigin,
  );
}

export default definePlugin((ctx) => {
  ctx.tools.register((tool) => toolCall(ctx, tool));
  ctx.rpc.handle("context", (input) => {
    const projectId = input.projectId == null ? null : text(input, "projectId");
    return catalog(ctx.db, projectId);
  });
  ctx.rpc.handle("review", (input) => {
    only(input, [...reads, "scope", "projectId"]);
    if (input.projectId !== undefined && input.scope !== "project")
      invalid("Select project scope to filter by project.");
    const access =
      input.scope === undefined || input.scope === "all"
        ? "settings"
        : scope(
            input.scope,
            input.scope === "project" ? text(input, "projectId") : null,
            false,
          );
    return list(ctx.db, access, input);
  });
  ctx.rpc.handle("get", (input) => {
    only(input, ["id", "version"]);
    return get(ctx.db, "settings", input);
  });
  ctx.rpc.handle("history", (input) => {
    only(input, ["id", "offset"]);
    return list(ctx.db, "settings", input, true);
  });
  ctx.rpc.handle("save", (input) => save(ctx, input));
  ctx.rpc.handle("forget", (input) => {
    only(input, updateFields);
    return write(ctx.db, "settings", "forget", input, settingsOrigin);
  });
});
