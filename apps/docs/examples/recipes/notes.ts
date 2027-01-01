import { definePlugin, text } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  ctx.rpc.handle("add", async (input) => {
    const { lastInsertRowid } = await ctx.db.run({
      sql: "INSERT INTO notes (body) VALUES (?)",
      params: [text(input, "body")],
    });
    return ctx.db.get<{ id: number; body: string }>({
      sql: "SELECT id, body FROM notes WHERE id = ?",
      params: [lastInsertRowid],
    });
  });
  ctx.rpc.handle("recent", () =>
    ctx.db.all({
      sql: "SELECT id, body FROM notes ORDER BY pinned DESC, id DESC LIMIT 20",
    }),
  );
});
