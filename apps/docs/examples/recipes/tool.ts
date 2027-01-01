import { definePlugin, text } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  ctx.tools.register(({ arguments: args }) => {
    const value = text(args, "value");
    return { characters: Array.from(value).length };
  });
});
