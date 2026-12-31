import {
  type Chat,
  definePlugin,
  integer,
  PluginError,
  text,
} from "@inf.codes/plugin-sdk/server";

type Note = { id: number; text: string };
const pin = { scope: "profile", key: "pinned" } as const;

export default definePlugin((ctx) => {
  async function note(id: number) {
    const row = await ctx.db.get<Note>({
      sql: "SELECT id, text FROM notes WHERE id = ?",
      params: [id],
    });
    if (!row) throw new PluginError("not_found", "Unknown note");
    return row;
  }

  ctx.rpc.handle("add", async (input) => {
    const body = text(input, "text");
    const row = await ctx.db.run({
      sql: "INSERT INTO notes (text) VALUES (?)",
      params: [body],
    });
    return { id: row.lastInsertRowid, text: body };
  });
  ctx.rpc.handle("list", () =>
    ctx.db.all<Note>({ sql: "SELECT id, text FROM notes ORDER BY id DESC" }),
  );
  ctx.rpc.handle("pin", async (input) => {
    const { id } = await note(integer(input, "id"));
    return ctx.values.set({
      ...pin,
      value: id,
      expectedRevision:
        input.expectedRevision === undefined
          ? undefined
          : integer(input, "expectedRevision"),
    });
  });
  ctx.rpc.handle("pinned", () => ctx.values.get(pin));
  ctx.rpc.handle("chat", async (input) => {
    const { text: body } = await note(integer(input, "id"));
    return ctx.rpc.call<Chat>({
      plugin: "inf.projects",
      method: "chat",
      params: {
        workspaceId: text(input, "workspaceId"),
        title: Array.from(body.trim()).slice(0, 80).join(""),
      },
    });
  });
});
