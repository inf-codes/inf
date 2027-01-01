import { definePlugin, integer, text } from "@inf.codes/plugin-sdk/server";

const note = { scope: "profile", key: "note" } as const;

export default definePlugin((ctx) => {
  ctx.rpc.handle(
    "load",
    async () => (await ctx.values.get(note)) ?? { value: "", revision: 0 },
  );

  ctx.rpc.handle("save", (input) =>
    ctx.values.set({
      ...note,
      value: text(input, "body").trim(),
      expectedRevision: integer(input, "revision"),
    }),
  );
});
