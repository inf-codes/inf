import { definePlugin, PluginError } from "@inf.codes/plugin-sdk/server";

export default definePlugin((ctx) => {
  /** @param {string} text */
  async function echo(text) {
    await ctx.turn.delta({ text: "Echo: " });
    await ctx.turn.delta({ text });
    return /** @type {const} */ ({ status: "completed" });
  }
  ctx.providers.register({
    run({ text }) {
      if (text === "/form")
        return ctx.turn
          .askForm({
            question: "Choose a test setup",
            questions: [
              {
                id: "target",
                prompt: "Which platforms?",
                shortLabel: "Platforms",
                multiSelect: true,
                required: true,
                allowFreeText: false,
                options: [
                  { label: "Desktop", value: "desktop" },
                  { label: "Phone", value: "phone" },
                ],
              },
              {
                id: "details",
                prompt: "Any extra details?",
                required: false,
                multiSelect: false,
                allowFreeText: true,
                options: [],
              },
            ],
          })
          .then((answers) => echo(JSON.stringify(answers)));
      if (text === "/wait") return { status: "running" };
      if (text === "/fail")
        throw new PluginError("provider_failed", "Test provider failed");
      if (text === "/ask" || text.startsWith("/ask ")) {
        return {
          status: "waiting_for_input",
          question: text.slice(4).trim() || "Continue?",
        };
      }
      return echo(text);
    },
    respond({ answer }) {
      return echo(answer);
    },
  });
});
