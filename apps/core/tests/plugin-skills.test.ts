import { expect, test } from "bun:test";
import { join } from "node:path";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import { catalog, newProfile, root, start } from "./harness";

const providerId = "fixture.skills";
const plugin = "example.chats";
const mention = "$example.chats:find";

async function setup() {
  const temp = newProfile();
  const example = join(root, "examples/chat-search");
  const { server } = await readPlugin(example);
  const search = await buildServer(example, { ...server, optional: true });
  await Bun.write(
    join(temp, "server.ts"),
    `
    import {definePlugin} from "@inf.codes/plugin-sdk/server";
    async function failure(callback) {
      try { await callback(); return "unexpected success"; }
      catch (error) { return error.code; }
    }
    export default definePlugin(ctx=>{
      ctx.rpc.handle("inspect",()=>ctx.turn.skills());
      ctx.jobs.register("foreign", ({params})=>ctx.turns.start(params));
      const run=async (input)=>{
        if (input.text.startsWith("pause") && !input.answer)
          return {status:"waiting_for_input",question:"Continue?"};
        const skills=await ctx.turn.skills();
        const tools=(await ctx.turn.tools()).filter(t=>t.name.startsWith("inf_skill_"));
        const name = tools[0]?.name ?? input.text.match(/inf_skill_[a-z0-9_]+/)?.[0];
        const data = {skills,tools:tools.map(t=>t.name)};
        if (name) {
          const call = (callId,args)=>ctx.turn.callTool({name,callId,arguments:args});
          const args={query:"invoice"};
          data.unknown=await failure(()=>call("bad",{...args,plugin:"other"}));
          if (!tools.length) data.denied=await failure(()=>call("forged",args));
          else {
            data.titles=await call("one",args);
            data.duplicate=await failure(()=>call("one",args));
          }
        }
        await ctx.turn.delta({text:JSON.stringify(data)});
        return {status:"completed"};
      };
      ctx.providers.register({run,respond:run});
    });
  `,
  );
  const definition = {
    id: providerId,
    version: "1.0.0",
    entries: { server: "server.ts" },
    methods: ["provider.run", "provider.respond", "inspect", "worker.foreign"],
    permissions: ["provider.run", "jobs.run", "turns.write"],
    provider: { id: providerId, name: "Skills fixture" },
    jobs: { foreign: {} },
  };
  const provider = await buildServer(temp, definition);
  const file = join(temp, "catalog.json");
  await Bun.write(
    file,
    JSON.stringify([...(await Bun.file(catalog).json()), search, provider]),
  );
  const core = start(temp, file);
  const { chat } = await core.open("Review invoices");
  const send = (text: string) =>
    core.conversation("send", {
      chatId: chat.id,
      providerId,
      text,
      operationId: crypto.randomUUID(),
    });
  const answer = async (id: string) => {
    await core.waitFor(id, "completed");
    const state = await core.call("state.snapshot");
    return JSON.parse(
      state.messages.find(
        (m: { turnId: string; role: string }) =>
          m.turnId === id && m.role === "assistant",
      ).text,
    );
  };
  return {
    core,
    chat,
    send,
    answer,
    ask: async (text: string) => answer((await send(text)).id),
  };
}

test("a plugin skill exposes only its selected method on that turn, validates inputs and expires", async () => {
  const { core, ask } = await setup();
  try {
    const list = async () =>
      (await core.call("state.snapshot")).plugins.find(
        (p: { id: string }) => p.id === plugin,
      );
    expect((await list()).skills).toEqual([
      {
        name: "find",
        description:
          "Search active chat titles on this computer and list the matches.",
      },
    ]);
    await expect(core.plugin(providerId, "inspect")).rejects.toMatchObject({
      code: "permission_denied",
    });
    const selected = await ask(`Use ${mention}, then ${mention} for invoice.`);
    expect(selected.skills).toHaveLength(1);
    expect(selected.skills[0].body).toContain("search chat titles");
    expect(selected.skills[0].plugin).toBe(plugin);
    expect(selected.tools).toEqual([selected.skills[0].tool]);
    expect(selected.tools[0]).toMatch(/^inf_skill_find_[a-f0-9]{12}$/);
    expect(selected.unknown).not.toBe("unexpected success");
    expect(selected.duplicate).toBe("duplicate_tool_call");
    expect(selected.titles).toEqual(["Review invoices"]);
    const forged = await ask(
      `${selected.tools[0]} x${mention} ${mention}er https://example.com/${mention}`,
    );
    expect(forged.skills).toEqual([]);
    expect(forged.tools).toEqual([]);
    expect(forged.denied).toBe("permission_denied");
    const guide = await ask("$inf.inf-control:delegate check progress");
    expect(guide.skills[0].body).toContain("inf_control");
    expect(guide.skills[0].tool).toBeUndefined();
    expect(guide.tools).toEqual([]);
    await core.call("plugins.enable", { id: plugin, enabled: false });
    expect((await list()).skills ?? []).toBeEmpty();
    expect((await ask(mention)).skills).toEqual([]);
  } finally {
    await core.stop();
  }
});

test("re-enabling a plugin cannot revive a previous skill selection, and foreign jobs cannot select it", async () => {
  const { core, chat, send, answer } = await setup();
  try {
    const waiting = await send(`pause ${mention}`);
    const { interactionId } = await core.waitFor(
      waiting.id,
      "waiting_for_input",
    );
    for (const enabled of [false, true])
      await core.call("plugins.enable", { id: plugin, enabled });
    await core.call("turns.respond", {
      turnId: waiting.id,
      interactionId,
      answer: "ok",
    });
    expect((await answer(waiting.id)).skills).toEqual([]);
    const run = await core.call("jobs.run", {
      plugin: providerId,
      job: "foreign",
      params: {
        chatId: chat.id,
        providerId,
        text: mention,
        operationId: "worker",
      },
    });
    for (let i = 0; i < 100; i++) {
      const latest = (await core.call("jobs.list", { plugin: providerId }))
        .runs[0];
      if (latest.id === run.id && latest.status === "completed") {
        expect(await answer(latest.result.id)).toEqual({
          skills: [],
          tools: [],
        });
        return;
      }
      if (latest.status === "failed") throw Error(latest.error);
      await Bun.sleep(20);
    }
    throw Error("Worker did not run");
  } finally {
    await core.stop();
  }
});
