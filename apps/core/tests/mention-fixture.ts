import { join } from "node:path";
import { buildServer } from "../../../packages/plugin-sdk/build";
import { catalog, newProfile } from "./harness";

export const control = "inf.inf-control";
export const coordinator = "fixture.coordinator";
export const neon = "inf.provider-antigravity";
export const astra = "inf.provider-codex";
export const prompt =
  "Посмотри погоду в Туле через @Neon, и сократи сводку до 1 предложения через @Astra";
export const answer = "В Туле солнечно и +12 °C.";
export const followup = "Уже есть сводка от @GPT-6.3-Astra?";
export const checking = "@GPT-6.3-Astra ждёт ответа в дочернем чате.";
export const single = "пусть @GPT-6.3-Astra тогда проверит погоду";

// Deterministic models. The actual plugin tool, context, mesh, jobs and
// conversation API run in isolated Core profiles. No account or real CLI.
export async function mentionCatalog() {
  const folder = newProfile();
  const packages = (await Bun.file(catalog).json()).filter(
    ({ manifest }: { manifest: { id: string } }) =>
      ![neon, astra].includes(manifest.id),
  );
  await Bun.write(
    join(folder, "server.ts"),
    `
    import {definePlugin} from "@inf.codes/plugin-sdk/server";
    export default definePlugin(ctx=>{
      ctx.rpc.handle("check",()=>({models:[{id:"gpt-6.3-astra",name:"GPT-6.3-Astra",default:true},{id:"gpt-luna",name:"GPT Luna"}]}));
      ctx.rpc.handle("catalog",()=>({models:[{id:"gemini-neon",name:"Gemini Neon",default:true}]}));
      ctx.rpc.handle("preferences",()=>({}));
      async function run(p){
        const data=p.pluginContext?.find(c=>c.plugin==="inf.inf-control");
        const meta=data && JSON.parse(data.text);
        const tool=async (args,callId="step")=>ctx.turn.callTool({name:"inf_control",callId,arguments:args});
        let text="Ordinary reply";
        if(p.text==="Show agent names"){
          await ctx.turn.delta({text:"Сначала передам @Neon сбор данных, затем **@Luna** сократит сводку.\\n"});
          await ctx.turn.report({activity:{id:"call",kind:"tool",tool:"inf_control",title:"inf_control / start",status:"completed"}});
          text="@Neon проверяет погоду. Затем @Luna сократит сводку.\\n\\nname@Neon.net, @unknown, "+String.fromCharCode(96)+"@Neon"+String.fromCharCode(96)+" и [**@Luna**](https://example.org).";
        }else if(meta?.role==="coordinator"){
          if(p.text==="${followup}"){
            if(!meta.recentAssignment) throw Error("Did not find the previous assignment");
            const status=await tool({action:"tasks"});
            if(status.status==="waiting_for_input" && status.automaticReport) text="${checking}";
            else if(status.status==="completed" && status.result) text=status.result;
            else throw Error("Unexpected status "+JSON.stringify(status));
            let duplicate=false;
            try {await tool({action:"start",title:"Duplicate",message:"Hold"},"duplicate");duplicate=true;} catch {}
            if(duplicate) throw Error("A status check started another assignment");
          }else if(meta.failed) text="Delivery failed";
          else if(meta.next){
            const first=meta.next===1;
            const single=p.text==="${single}";
            const message=first?(single||p.text.startsWith("Hold ")?"Hold":p.text.startsWith("Fail ")?"Fail":"Weather in Tula"):"One sentence: "+p.text.split("\\n").slice(1).join("\\n");
            const task={action:"start",title:first?"Weather":"Summary",message};
            for (const [id,args] of [["override",{...task,model:"unselected"}],["send",{action:"send",chat:"current",message}]]){
              let allowed=false;
              try {await tool(args,id);allowed=true;} catch {}
              if(allowed) throw Error("The agent changed the destination");
            }
            const response=await tool(task);
            if(!response.automaticReport) throw Error("No report expected");
            let duplicate=false;
            try {await tool(task,"duplicate");duplicate=true;} catch {}
            if(duplicate) throw Error("Duplicate assignment");
            text=single?"@GPT-6.3-Astra проверяет погоду.":first?"Сводку по Туле готовит @Neon.":"Сокращает @Astra.";
          } else text=p.text.split("\\n").slice(1).join("\\n");
        } else if (meta?.role==="worker" && meta.automaticReport){
          if (p.permission!=="read-only" || p.history) throw Error("Worker not isolated");
          if (p.text==="Hold" && !p.answer) return {status:"waiting_for_input",question:"Continue?"};
          if (p.text==="Fail") throw Error("Worker private stderr");
          if (p.text==="Hold" && p.answer) text="${answer}";
          else if(p.model==="gemini-neon" && p.text==="Weather in Tula") text="Tula. Sunny. 12 °C.";
          else if(p.model==="gpt-6.3-astra" && p.text==="One sentence: Tula. Sunny. 12 °C."){
            await tool({action:"reply",message:"${answer}",final:true});
            text="Reported";
          } else throw Error("Wrong model or task");
        }
        await ctx.turn.delta({text});
        return {status:"completed"};
      }
      ctx.providers.register({run,respond:run});
    });
  `,
  );
  for (const [id, name] of [
    [coordinator, "Coordinator"],
    [neon, "Antigravity"],
    [astra, "Codex"],
  ]) {
    packages.push(
      await buildServer(folder, {
        id,
        version: "1.0.0",
        entries: { server: "server.ts" },
        permissions: ["provider.run"],
        provider: { id, name },
        methods: [
          "provider.run",
          "provider.respond",
          "check",
          "catalog",
          "preferences",
        ],
      }),
    );
  }
  const file = join(folder, "catalog.json");
  await Bun.write(file, JSON.stringify(packages));
  return file;
}
