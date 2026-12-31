import { join } from "node:path";
import { buildServer, readPlugin } from "../../../packages/plugin-sdk/build";
import type { ThemeProposal } from "../../../plugins/theme-assist/contract";
import {
  type NamedTheme,
  presets,
} from "../../../plugins/theme-assist/palette";
import { catalog, newProfile, root, start } from "./harness";

const provider = "fixture.themes";
export const legacyPrompt = "сгенерируй тему для inf в стиле supabase";
export const legacyIntro =
  "Соберу тёмную тему с графитовыми панелями и фирменным зелёным акцентом Supabase. Проверю, как читается текст на разных поверхностях.";
const legacyPalette = {
  name: "Supabase Графит",
  background: "#171717",
  canvas: "#101010",
  frame: "#111111",
  sidebar: "#141414",
  card: "#1f1f1f",
  popover: "#242424",
  foreground: "#fafafa",
  secondary: "#b0b0b0",
  primary: "#3ecf8e",
  selection: "#193328",
  border: "#343434",
  control: "#555555",
  focus: "#3ecf8e",
  separator: "#2b2b2b",
};
export const legacyLine = `PROPOSE_THEME [redacted] ${JSON.stringify(legacyPalette)}`;
export const themes: NamedTheme[] = [
  {
    name: "Moon garden",
    colors: {
      ...presets.dark,
      background: "#1e172c",
      canvas: "#211932",
      frame: "#140f20",
      sidebar: "#1a1328",
      card: "#2b2140",
      popover: "#33274a",
      selection: "#493168",
      border: "#503d69",
      primary: "#90f3c9",
      control: "#535368",
      separator: "#353247",
      focus: "#defaff",
    },
  },
  {
    name: "Morning sun",
    colors: {
      ...presets.light,
      primary: "#6e4112",
      background: "#fff8e4",
      sidebar: "#faeed7",
      selection: "#fdd883",
    },
  },
];

async function buildCurrent(plugin: string) {
  const dir = join(root, "plugins", plugin);
  const { server } = await readPlugin(dir);
  if (!server) throw Error(`Missing server for ${plugin}`);
  return buildServer(dir, server);
}

export async function setupThemes() {
  const temp = newProfile();
  // The provider bundles its own copy of SDK fallback handling.
  const installed = await Promise.all(
    ["theme-assist", "provider-claude"].map(buildCurrent),
  );
  await Bun.write(
    join(temp, "server.ts"),
    `
    import {definePlugin} from "@inf.codes/plugin-sdk/server";
    export default definePlugin(ctx=>ctx.providers.register({
      async run(input) {
        const name = "propose_theme";
        const history = new Map(${JSON.stringify([
          [legacyPrompt, `${legacyIntro}\n\n${legacyLine}`],
          ["invalid palette", legacyLine.replace("#3ecf8e", "url(example)")],
          ["literal example", `\`\`\`text\n${legacyLine}`],
          [legacyLine, "This was a user message."],
        ])});
        if(history.has(input.text)) {
          await ctx.turn.delta({text:history.get(input.text)});
          return {status:"completed"};
        }
        const [first,second] = ${JSON.stringify(themes.map(({ name, colors }) => ({ name, ...colors })))};
        const check = async (callId,params) => {
          try {
            return await ctx.turn.callTool({name,callId,arguments:params,fallback:input.text==="fallback"});
          } catch (e) {return e.code;}
        };
        if(input.text==="wait") {
          await check("wait",{...first,name:"Лунный сад",primary:first.primary.toUpperCase()});
          return {status:"waiting_for_input",question:"Continue?"};
        }
        const result = await check("first",first);
        if(input.text==="failed") throw Error("failed after offering");
        if(input.text==="inspect"){
          const tools = await ctx.turn.tools();
          const {focus,...required} = first;
          await ctx.turn.delta({text:JSON.stringify({
            result, names:tools.map(t=>t.name),
            duplicate:await check("again",{...first,name:"Other label",primary:first.primary.toUpperCase()}),
            forged:await check("wrong",{...first,source:"forged"}),
            injected:await check("injected",{...first,background:"url(a)"}),
            invalid:await check("invalid",{...first,name:"<b>bad</b>"}),
            missing:await check("missing",{...first,foreground:undefined}),
            optional:await check("badOptional",{...required,focus:"#xyzxyz"}),
            unknown:await check("unknown",{...first,css:"color:red"}),
          })});
        } else if(input.text==="many"){
          const results = [result];
          for (let i=1;i<=6;i++)
            results.push(await check(String(i),{...first,name:"Choice "+i,primary:"#00000"+i}));
          await ctx.turn.delta({text:JSON.stringify(results)});
        } else {
          if(input.text==="themes") await check("second",second);
          await ctx.turn.delta({text:"Choose a palette to preview in Inf."});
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
    provider: { id: provider, name: "Theme fixture" },
  };
  const fixture = await buildServer(temp, definition);
  const file = join(temp, "catalog.json");
  const entries = (await Bun.file(catalog).json()).filter(
    (e: { manifest: { id: string } }) =>
      !installed.some((p) => p.manifest.id === e.manifest.id),
  );
  await Bun.write(file, JSON.stringify([...entries, ...installed, fixture]));
  const core = start(temp, file);
  await core.conversation("setDefaultProvider", {
    providerId: provider,
    expectedRevision: 0,
  });
  const { chat } = await core.open("Choose a theme");
  async function send(text: string, chatId = chat.id) {
    const turn = await core.conversation("send", {
      chatId,
      providerId: provider,
      text,
      operationId: crypto.randomUUID(),
    });
    const status =
      text === "wait"
        ? "waiting_for_input"
        : text === "failed"
          ? "failed"
          : "completed";
    return core.waitFor(turn.id, status);
  }
  const query = (source = chat.id): Promise<ThemeProposal[]> =>
    core.plugin("inf.theme-assist", "proposals", { source });
  return { core, chat, send, query, file };
}
