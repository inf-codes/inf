import { definePlugin, text } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  const list = () =>
    ctx.db.all({ sql: "SELECT id, body FROM notes ORDER BY id DESC LIMIT 50" });
  ctx.rpc.handle("list", list);
  ctx.rpc.handle("add", async (input) => {
    const body = text(input, "body").trim();
    if (!body || body.length > 2000) throw Error("Invalid note");
    await ctx.db.run({
      sql: "INSERT INTO notes(body) VALUES (?)",
      params: [body],
    });
    return list();
  });
});
