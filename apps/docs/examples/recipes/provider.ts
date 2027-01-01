import { definePlugin } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  async function reply(text: string) {
    await ctx.turn.delta({ text });
    return { status: "completed" } as const;
  }
  ctx.providers.register({
    run(input) {
      if (input.text === "/ask") {
        return { status: "waiting_for_input", question: "Which city?" };
      }
      return reply(input.text);
    },
    respond(input) {
      return reply(input.answer);
    },
  });
});
