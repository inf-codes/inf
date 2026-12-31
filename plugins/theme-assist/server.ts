import {
  definePlugin,
  type PluginContext,
  PluginError,
  type ToolRequest,
  text,
} from "@inf.codes/plugin-sdk/server";
import { roles, type ThemeProposal, validTheme } from "./contract.ts";

const variants = 6;
const recent = 24;
type Stored = {
  cursor: number;
  id: string;
  turnId: string;
  name: string;
  colors: string;
};

// The model controls only name and colors. Core binds the current running
// turn and its chat to the tool request before entering this plugin.
async function propose(ctx: PluginContext, tool: ToolRequest) {
  const { name, ...colors } = tool.arguments;
  const theme = { name, colors };
  if (!validTheme(theme))
    throw new PluginError(
      "invalid_params",
      "Supply a theme name and #rrggbb colors only.",
    );
  // Canonical key order and case make retries compare equal, even if the
  // provider serialized the palette differently or used a new call ID.
  const palette = JSON.stringify(
    Object.fromEntries(
      roles.flatMap((role) => {
        const value = theme.colors[role];
        return value ? [[role, value.toLowerCase()]] : [];
      }),
    ),
  );
  const { changes } = await ctx.db.run({
    sql: `INSERT INTO proposals(id,source,turnId,name,colors)
      SELECT lower(hex(randomblob(16))), ?, ?, ?, ?
      WHERE (SELECT COUNT(*) FROM proposals WHERE turnId=?) < ?
      ON CONFLICT DO NOTHING`,
    params: [
      tool.chatId,
      tool.turnId,
      theme.name,
      palette,
      tool.turnId,
      variants,
    ],
  });
  if (!changes)
    throw new PluginError(
      "duplicate_or_limit",
      "Offer up to six distinct theme names and palettes per reply.",
    );
  if (tool.fallback) return "Your theme is ready to preview in this chat.";
  return {
    status: "proposed",
    installed: false,
    message: "The user can choose this theme in chat after your reply.",
  };
}

async function proposals(
  ctx: PluginContext,
  source: string,
): Promise<ThemeProposal[]> {
  // A turn may still fail after its tool call. Check its final status before
  // exposing suggestions and skip failed turns when paging through history.
  const completed = new Map<string, boolean>();
  const groups = new Map<string, ThemeProposal[]>();
  let before = Number.MAX_SAFE_INTEGER;
  let count = 0;
  while (count < recent) {
    const rows = await ctx.db.all<Stored>({
      sql: `SELECT rowid AS cursor,id,turnId,name,colors FROM proposals
        WHERE source=? AND rowid<? ORDER BY rowid DESC LIMIT ?`,
      params: [source, before, recent],
    });
    for (const { cursor, id, turnId, name, colors } of rows) {
      before = cursor;
      if (!completed.has(turnId)) {
        const turn = await ctx.turns.get({ turnId });
        completed.set(
          turnId,
          turn.chatId === source && turn.status === "completed",
        );
      }
      if (!completed.get(turnId)) continue;
      const theme = { name, colors: JSON.parse(colors) };
      if (!validTheme(theme)) continue;
      const group = groups.get(turnId) ?? [];
      group.unshift({ id, source, turnId, theme });
      groups.set(turnId, group);
      if (++count === recent) break;
    }
    if (rows.length < recent) break;
  }
  return [...groups.values()].flat();
}

export default definePlugin((ctx) => {
  ctx.tools.register((tool) => propose(ctx, tool));
  ctx.rpc.handle("proposals", (input) => proposals(ctx, text(input, "source")));
});
