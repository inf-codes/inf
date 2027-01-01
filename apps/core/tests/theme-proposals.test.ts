import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { readPlugin } from "../../../packages/plugin-sdk/build";
import {
  baseRoles,
  optionalRoles,
} from "../../../plugins/theme-assist/palette";
import { root, start } from "./harness";
import { setupThemes, themes } from "./theme-fixture";

test("the theme tool shares the palette schema and Settings stays independently updatable", async () => {
  const { server, view } = await readPlugin(join(root, "plugins/theme-assist"));
  const settings = await readPlugin(join(root, "plugins/settings"));
  expect(settings.view.id).toBe("inf.settings");
  expect(settings.server).toBeUndefined();
  expect(settings.view.unified).toBeUndefined();
  expect(view.unified).toBe(true);
  expect(view.id).toBe(server.id);
  expect(view.version).toBe(server.version);
  expect(server).toMatchObject({
    id: "inf.theme-assist",
    optional: true,
    permissions: ["db.own", "turns.read"],
  });
  expect(view.permissions).toContain("rpc:inf.theme-assist/proposals");
  expect(view.permissions).not.toContain("rpc:inf.theme-assist/tool.run");
  expect(server.methods).toEqual(["tool.run", "proposals"]);
  const { inputSchema } = server.tool;
  expect(inputSchema.additionalProperties).toBe(false);
  expect(inputSchema.required).toEqual(["name", ...baseRoles]);
  expect(Object.keys(inputSchema.properties)).toEqual([
    "name",
    ...baseRoles,
    ...optionalRoles,
  ]);
  for (const role of [...baseRoles, ...optionalRoles]) {
    expect(inputSchema.properties[role]).toMatchObject({
      type: "string",
      maxLength: 7,
      description: expect.any(String),
    });
  }
});

test("only provider tools can suggest named colors, rejecting forged origins, invalid colors and CSS", async () => {
  const { core, chat, send, query } = await setupThemes();
  try {
    await expect(
      core.plugin("inf.theme-assist", "tool.run", {
        chatId: chat.id,
        turnId: "fake",
        arguments: { name: themes[0].name, ...themes[0].colors },
      }),
    ).rejects.toMatchObject({ code: "permission_denied" });
    await expect(
      core.plugin("inf.theme-assist", "proposals", {
        source: chat.id,
        install: true,
      }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    expect(await query()).toEqual([]);
    const turn = await send("inspect");
    const messages = await core.conversation("history", { chatId: chat.id });
    const report = JSON.parse(messages.at(-1).text);
    expect(report.names).toContain("propose_theme");
    expect(report.names).toContain("inf_control");
    expect(report).toMatchObject({
      result: { status: "proposed", installed: false },
      duplicate: "duplicate_or_limit",
      forged: "invalid_params",
      injected: "invalid_params",
      invalid: "invalid_params",
      missing: "invalid_params",
      optional: "invalid_params",
      unknown: "invalid_params",
    });
    expect(await query()).toEqual([
      {
        id: expect.any(String),
        source: chat.id,
        turnId: turn.id,
        theme: themes[0],
      },
    ]);
  } finally {
    await core.stop();
  }
});

test.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "Claude fallback stores a readable theme reply without JSON, quotes or a tool marker",
  async () => {
    const { core, chat, query } = await setupThemes();
    try {
      // Only the CLI is synthetic. The bundled Claude adapter and theme
      // plugin exchange the current turn's authenticated call through Core.
      const path = join(core.profile, "claude");
      const providerId = "inf.provider-claude";
      const { name, colors } = themes[0];
      await Bun.write(
        path,
        `#!${process.execPath} --no-env-file
        const prompt=JSON.parse(await Bun.stdin.text()).message.content.at(-1).text;
        const template=prompt.match(/<TAG> [0-9a-f]{32} /)?.[0];
        if(!template || !prompt.includes("PROPOSE_THEME")) throw Error("Missing theme marker");
        const prefix=template.replace("<TAG>","PROPOSE_THEME");
        const result=prefix+JSON.stringify(${JSON.stringify({ name, ...colors })});
        for(const text of [result.slice(0,7),result.slice(7)])
          console.log(JSON.stringify({type:"stream_event",event:{type:"content_block_delta",delta:{type:"text_delta",text}}}));
        console.log(JSON.stringify({type:"result",subtype:"success",result,stop_reason:"end_turn"}));
      `,
      );
      await chmod(path, 0o700);
      await core.call("binaries.bind", {
        plugin: providerId,
        binary: "claude",
        path,
      });
      const { id } = await core.conversation("send", {
        chatId: chat.id,
        providerId,
        text: "Make a garden theme for Inf",
        operationId: "claude-theme",
      });
      await core.waitFor(id, "completed");
      const messages = await core.conversation("history", { chatId: chat.id });
      expect(messages.at(-1).text).toBe(
        "Your theme is ready to preview in this chat.",
      );
      expect((await query()).map((item) => item.theme)).toEqual([themes[0]]);
    } finally {
      await core.stop();
    }
  },
);

test("a palette is hidden until its turn finishes, even when waiting for input", async () => {
  const { core, send, query } = await setupThemes();
  try {
    const turn = await send("wait");
    expect(await query()).toEqual([]);
    await core.call("turns.respond", {
      turnId: turn.id,
      interactionId: turn.interactionId,
      answer: "yes",
    });
    await core.waitFor(turn.id, "completed");
    expect((await query()).map((p) => p.theme)).toEqual([
      { ...themes[0], name: "Лунный сад" },
    ]);
  } finally {
    await core.stop();
  }
});

test("chat palettes survive restart, preserve tool order and exclude failed responses or other chats", async () => {
  const { core, chat, send, query, file } = await setupThemes();
  try {
    const first = await send("themes");
    const pair = await query();
    expect(pair.map((p) => p.theme)).toEqual(themes);
    expect(pair.map((p) => p.turnId)).toEqual([first.id, first.id]);
    expect(pair[0].id).not.toBe(pair[1].id);
    await send("failed");
    expect(await query()).toEqual(pair);
    const second = await send("fallback");
    const all = await query();
    expect(all.slice(1)).toEqual(pair);
    expect(all[0]).toMatchObject({
      source: chat.id,
      turnId: second.id,
      theme: themes[0],
    });
    const other = await core.plugin("inf.projects", "chat", {
      workspaceId: chat.workspaceId,
      title: "Other chat",
    });
    expect(await query(other.id)).toEqual([]);
    const third = await send("themes", other.id);
    expect((await query(other.id)).map((p) => p.turnId)).toEqual([
      third.id,
      third.id,
    ]);
    expect(await query()).toEqual(all);
    await core.stop();
    const restarted = start(core.profile, file);
    try {
      expect(
        await restarted.plugin("inf.theme-assist", "proposals", {
          source: chat.id,
        }),
      ).toEqual(all);
    } finally {
      await restarted.stop();
    }
  } finally {
    await core.stop();
  }
});

test("six alternatives per reply and the most recent 24 are returned newest reply first", async () => {
  const { core, chat, send, query } = await setupThemes();
  try {
    const turns: string[] = [];
    for (let i = 0; i < 5; i++) turns.unshift((await send("many")).id);
    const messages = await core.conversation("history", { chatId: chat.id });
    const receipts = JSON.parse(messages.at(-1).text);
    expect(receipts[6]).toBe("duplicate_or_limit");
    await send("failed");
    const items = await query();
    expect(items).toHaveLength(24);
    expect([...new Set(items.map((p) => p.turnId))]).toEqual(turns.slice(0, 4));
    expect(items.slice(0, 6).map((p) => p.theme.name)).toEqual([
      themes[0].name,
      "Choice 1",
      "Choice 2",
      "Choice 3",
      "Choice 4",
      "Choice 5",
    ]);
  } finally {
    await core.stop();
  }
});
