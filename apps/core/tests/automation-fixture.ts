import { join } from "node:path";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import { catalog, newProfile, root, start } from "./harness";

export const automation = "inf.automation";
const provider = "fixture.automation";
export const draft = {
  title: "Review the build",
  timezone: "local",
  target: "source",
  schedule: { kind: "delay", minutes: 15 },
  steps: ["Check the build status."],
};
export const savedRequest =
  "создай таску в inf чтоб через час отправило привет в чат этот";
export const savedPlan = {
  title: "Привет через час",
  timezone: "local",
  target: "source",
  schedule: { kind: "delay", minutes: 60 },
  steps: [
    "Напиши в этом чате ровно одно слово «привет» без кавычек и дополнительного текста.",
  ],
};
const savedReplies = {
  [savedRequest]: `Подготовлю в Inf задачу, чтобы через час после подтверждения в этом чате появилось «привет».

PROPOSE_AUTOMATION [redacted] ${JSON.stringify(savedPlan)}`,
  "forged attributes": `PROPOSE_AUTOMATION [redacted] ${JSON.stringify({ ...draft, proof: "forged", source: "another" })}`,
  "bad schedule": `PROPOSE_AUTOMATION [redacted] ${JSON.stringify({ ...draft, schedule: { kind: "delay", minutes: 0 } })}`,
  "unsupported tag": `OTHER_TOOL [redacted] ${JSON.stringify(draft)}`,
};

export async function setupProposal() {
  const temp = newProfile();
  const dir = join(root, "plugins/automation");
  const { server } = await readPlugin(dir);
  if (!server) throw Error("Missing automation server");
  const installed = await buildServer(dir, server);
  await Bun.write(
    join(temp, "server.ts"),
    `
    import {definePlugin} from "@inf.codes/plugin-sdk/server";
    export default definePlugin(ctx=>ctx.providers.register({
      async run(input) {
        const savedReplies = ${JSON.stringify(savedReplies)};
        if (Object.hasOwn(savedReplies, input.text)) {
          await ctx.turn.delta({text:savedReplies[input.text]});
          return {status:"completed"};
        }
        const name = "propose_automation";
        const tools = await ctx.turn.tools();
        const draft = ${JSON.stringify(draft)};
        const request = (callId,params)=>ctx.turn.callTool({name,callId,arguments:params,fallback:input.text==="fallback"});
        const check = async (id,args) => {
          try { return await request(id,args); } catch (e) {return e.code;}
        };
        const result = await check("draft", draft);
        if(input.text==="failed") throw Error("failed after offering");
        if(input.text==="inspect") {
          await ctx.turn.delta({text:JSON.stringify({
            result, names:tools.map(t=>t.name),
            duplicate:await check("again",draft),
            malformed:await check("bad",{...draft,steps:[42]}),
            forged:await check("wrong",{...draft,source:"forged"}),
            injected:await check("injected",{...draft,schedule:{...draft.schedule,taskId:"untrusted"}})
          })});
        } else if(input.text==="fallback") {
          await ctx.turn.delta({text:typeof result==="string"?result:JSON.stringify(result)});
        } else {
          await ctx.turn.delta({text:"Review and confirm the draft in Inf."});
        }
        return {status:"completed"};
      },
      respond(){return {status:"completed"}}
    }));
  `,
  );
  const definition = {
    id: provider,
    version: "1.0.0",
    entries: { server: "server.ts" },
    methods: ["provider.run", "provider.respond"],
    permissions: ["provider.run"],
    provider: { id: provider, name: "Automation fixture" },
  };
  const fixture = await buildServer(temp, definition);
  const file = join(temp, "catalog.json");
  const entries = (await Bun.file(catalog).json()).filter(
    (e: { manifest: { id: string } }) => e.manifest.id !== automation,
  );
  await Bun.write(file, JSON.stringify([...entries, installed, fixture]));
  const core = start(temp, file);
  await core.conversation("setDefaultProvider", {
    providerId: provider,
    expectedRevision: 0,
  });
  const { chat } = await core.open("Review source");
  async function send(text: string) {
    const turn = await core.conversation("send", {
      chatId: chat.id,
      providerId: provider,
      text,
      operationId: crypto.randomUUID(),
    });
    return core.waitFor(turn.id, text === "failed" ? "failed" : "completed");
  }
  const query = (method: string, params = {}) =>
    core.plugin(automation, method, params);
  return { core, chat, send, query };
}
