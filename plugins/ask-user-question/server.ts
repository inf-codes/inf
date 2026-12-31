import { definePlugin } from "@inf.codes/plugin-sdk/server";
import { form, toolResult } from "./questions.ts";

export default definePlugin((ctx) => {
  ctx.tools.register(async (tool) => {
    // Core pins the form to this live call and resumes its provider. Never
    // accept a destination from the model or start a separate continuation.
    const request = form(tool.arguments);
    const answers = await ctx.turn.askForm(request);
    return toolResult(request.questions, answers);
  });
});
