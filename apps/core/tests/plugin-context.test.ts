import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import { catalog, newProfile, root, start } from "./harness";

const provider = "fixture.agent";
const native = "fixture.native";
const ask = "inf.ask-user-question";
const memory = "inf.memory";
const tool = "inf_ask_user_question";
const forbidden = { code: "permission_denied" };

async function bundled(folder: string) {
  const path = join(root, "plugins", folder);
  const { server } = await readPlugin(path);
  return buildServer(path, server);
}

async function fixture() {
  const folder = newProfile();
  const entries = (await Bun.file(catalog).json()).filter(
    ({ manifest }: { manifest: { id: string } }) =>
      ["inf.projects", "inf.conversation"].includes(manifest.id),
  );
  await Bun.write(
    join(folder, "server.ts"),
    `
    import {definePlugin} from "@inf.codes/plugin-sdk/server";
    export default definePlugin(ctx=>{
      const key = {scope:"profile",key:"request"};
      ctx.rpc.handle("inspect", async ()=>(await ctx.values.get(key)).value);
      ctx.jobs.register("foreign", ({params})=>ctx.turns.start(params));
      async function run(p) {
        const tools = await ctx.turn.tools();
        const data = {context:p.pluginContext ?? [], tools:tools.map(t=>t.name)};
        if (p.text === "ask") {
          try {
            data.result = await ctx.turn.callTool({
              name:"inf_ask_user_question",callId:"one",arguments:{questions:[{
                header:"Format", question:"Pick a format", options:[
                  {label:"SVG",description:"Vector"}, {label:"PNG",description:"Raster"}
                ]
              }]}
            });
          } catch (e) { data.error = e.code; }
        }
        await ctx.values.set({...key,value:data});
        await ctx.turn.delta({text:"Done"});
        return {status:"completed"};
      }
      ctx.providers.register({run,respond:run});
    });
  `,
  );
  const base = { version: "1.0.0", entries: { server: "server.ts" } };
  for (const id of [provider, native]) {
    const definition = {
      ...base,
      id,
      provider: { id, name: id, nativeQuestions: id === native },
      permissions: ["provider.run", "values.own", "jobs.run", "turns.write"],
      methods: [
        "provider.run",
        "provider.respond",
        "inspect",
        "worker.foreign",
      ],
      jobs: { foreign: {} },
    };
    entries.push(await buildServer(folder, definition));
  }
  const hook = {
    ...base,
    entries: { server: "server.js" },
    methods: ["context"],
    context: { method: "context" },
    permissions: ["context.provide", "values.own"],
  };
  entries.push(
    await bundled("memory"),
    await bundled("ask-user-question"),
    {
      manifest: { ...hook, id: "fixture.probe" },
      source: `export default function(method,params){
        const write=JSON.parse(__infCall("values.set",JSON.stringify({scope:"profile",key:"x",value:1})));
        return {text:JSON.stringify({params,write:write.error?.code})};
      }`,
    },
    {
      manifest: { ...hook, id: "fixture.broken" },
      source: 'export default () => { throw Error("unavailable"); }',
    },
  );
  const file = join(folder, "plugins.json");
  await Bun.write(file, JSON.stringify(entries));
  return file;
}

const file = await fixture();

async function setup() {
  const core = start(newProfile(), file);
  const { chat, project, workspace } = await core.open();
  const send = (text: string, providerId = provider, chatId = chat.id) =>
    core.conversation("send", {
      chatId,
      providerId,
      text,
      operationId: crypto.randomUUID(),
    });
  const result = async (id: string, providerId = provider) => {
    await core.waitFor(id, "completed");
    return core.plugin(providerId, "inspect");
  };
  return { core, chat, project, workspace, send, result };
}

test("private read-only hooks receive Core scope and only enabled, relevant summaries reach a provider", async () => {
  const { core, chat, project, workspace, send, result } = await setup();
  try {
    await expect(
      core.plugin(memory, "context", { projectId: project.id }),
    ).rejects.toMatchObject(forbidden);
    const plugins = await core.call("plugins.list");
    expect(
      plugins.find((p: { id: string }) => p.id === memory).methods,
    ).not.toContain("context");
    const note = {
      name: "fonts",
      summary: "Choose serif fonts",
      details: "Internal details",
      reason: "Fixture preference",
    };
    await core.plugin(memory, "save", {
      ...note,
      scope: "project",
      projectId: project.id,
    });
    const { id } = await send("inspect");
    const { context } = await result(id);
    expect(context.map((item: { plugin: string }) => item.plugin)).toEqual([
      "fixture.probe",
      memory,
    ]);
    expect(JSON.parse(context[0].text)).toEqual({
      params: {
        chatId: chat.id,
        workspaceId: workspace.id,
        projectId: project.id,
        turnId: id,
      },
      write: "permission_denied",
    });
    expect(context[1].text).toContain(note.summary);
    expect(context[1].text).not.toContain(note.details);
    expect(JSON.stringify(await core.call("state.snapshot"))).not.toContain(
      note.summary,
    );
    const other = await core.plugin("inf.projects", "open", {
      scratch: true,
      title: "Other",
    });
    expect(
      (await result((await send("inspect", provider, other.chat.id)).id))
        .context,
    ).toHaveLength(1);
    const run = await core.call("jobs.run", {
      plugin: provider,
      job: "foreign",
      params: {
        chatId: chat.id,
        providerId: provider,
        text: "job",
        operationId: "job",
      },
    });
    for (let i = 0; i < 100; i++) {
      const job = (await core.call("jobs.list", { plugin: provider })).runs[0];
      if (job.id === run.id && job.status === "completed") {
        expect((await result(job.result.id)).context).toBeEmpty();
        break;
      }
      if (i === 99 || job.status === "failed") throw Error(JSON.stringify(job));
      await Bun.sleep(20);
    }
    await core.call("plugins.enable", { id: memory, enabled: false });
    expect((await result((await send("inspect")).id)).context).toHaveLength(1);
  } finally {
    await core.stop();
  }
});

test("the fallback tool uses the live form and native-question providers cannot discover or invoke it", async () => {
  const { core, send, result } = await setup();
  try {
    await expect(core.plugin(ask, "tool.run", {})).rejects.toMatchObject(
      forbidden,
    );
    const other = await result((await send("ask", native)).id, native);
    expect(other.tools).not.toContain(tool);
    expect(other.error).toBe("permission_denied");
    const { id } = await send("ask");
    const form = await core.waitFor(id, "waiting_for_input");
    const question = form.questions[0];
    expect(question.prompt).toBe("Pick a format");
    const respond = (values: object) =>
      core.call("turns.respond", {
        turnId: id,
        interactionId: form.interactionId,
        answer: JSON.stringify(values),
      });
    await expect(respond({})).rejects.toMatchObject({ code: "invalid_params" });
    await respond({ [question.id]: [question.options[1].value] });
    const data = await result(id);
    expect(data.tools).toContain(tool);
    expect(data.result.answers).toEqual({ "Pick a format": "PNG" });
    await expect(respond({})).rejects.toMatchObject({
      code: "stale_interaction",
    });
    const waiting = await send("ask");
    await core.waitFor(waiting.id, "waiting_for_input");
    await core.call("plugins.enable", { id: ask, enabled: false });
    expect((await result(waiting.id)).error).toBe("turn_closed");
    const disabled = await result((await send("ask")).id);
    expect(disabled.tools).not.toContain(tool);
    expect(disabled.error).toBe("plugin_disabled");
  } finally {
    await core.stop();
  }
});
