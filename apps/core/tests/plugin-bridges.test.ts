import { expect, test } from "bun:test";
import { localCall } from "../../../plugins/mcp/stdio";
import { newProfile, start } from "./harness";

test.skipIf(process.platform === "win32")(
  "MCP uses the live profile socket and respects changes to write access",
  async () => {
    const core = start();
    try {
      await core.useEchoFixture();
      const { chat } = await core.open("MCP socket");
      const call = localCall(core.profile);
      expect(
        await call({ method: "read", params: { command: "chats.list" } }),
      ).toMatchObject({
        chats: [{ id: chat.id, title: chat.title, status: null }],
      });
      const send = () =>
        call({
          method: "run",
          params: {
            command: "turns.start",
            chatId: chat.id,
            operationId: crypto.randomUUID(),
            text: "hello from MCP",
          },
        });
      const denied = expect.objectContaining({ code: "permission_denied" });
      await expect(send()).rejects.toEqual(denied);
      const { revision } = await core.plugin("inf.mcp", "configure", {
        allowWrite: true,
        expectedRevision: 0,
      });
      const turn = await send();
      expect(turn).toMatchObject({
        chatId: chat.id,
        providerId: "inf.provider-test",
      });
      await core.waitFor((turn as { id: string }).id, "completed");
      await core.plugin("inf.mcp", "configure", {
        allowWrite: false,
        expectedRevision: revision,
      });
      await expect(send()).rejects.toEqual(denied);
      expect(
        await call({
          method: "read",
          params: { command: "messages.page", chatId: chat.id },
        }),
      ).toMatchObject({
        turns: [{ status: "completed" }],
        messages: [
          { role: "user", text: "hello from MCP" },
          { role: "assistant" },
        ],
      });
    } finally {
      await core.stop();
    }
  },
);

test("notification check-ins skip writes without destinations and throttle unchanged presence", async () => {
  const core = start();
  try {
    const { chat } = await core.open();
    const plugin = "inf.push-notifications";
    const sync = (channel: string, allowed: boolean) =>
      core.plugin(plugin, "sync", {
        client: channel,
        channel,
        active: true,
        allowed,
        focus: chat.id,
      });
    const change = expect.objectContaining({
      kind: "plugin.changed",
      data: { plugin },
    });
    const before = await core.call("state.snapshot");
    for (const channel of ["desktop", "web", "mobile"]) {
      expect(await sync(channel, false)).toMatchObject({
        notices: [],
        dismissed: [],
      });
    }
    const events = (after: number) => core.call("events.list", { after });
    expect(await events(before.cursor)).not.toContainEqual(change);
    await sync("desktop", true);
    expect(await events(before.cursor)).toContainEqual(change);
    const granted = await core.call("state.snapshot");
    await sync("desktop", true);
    expect(await events(granted.cursor)).not.toContainEqual(change);
  } finally {
    await core.stop();
  }
});

test("GitHub and Dots require credentials before requesting data", async () => {
  const core = start(undefined, undefined, {
    ...process.env,
    HOME: newProfile(),
  });
  try {
    expect(await core.plugin("inf.github", "status")).toMatchObject({
      configured: false,
    });
    await expect(
      core.plugin("inf.github", "work", {
        revision: 0,
        repos: ["org/code"],
        kind: "pr",
        state: "OPEN",
        query: "",
      }),
    ).rejects.toMatchObject({ code: "github_auth" });
    expect(await core.plugin("inf.dots", "status")).toMatchObject({
      token: false,
      loaded: false,
    });
    expect(await core.plugin("inf.dots", "catalog")).toEqual({ models: [] });
    expect(
      await core.plugin("inf.dots", "refresh", {
        expectedRevision: 0,
        connect: true,
      }),
    ).toMatchObject({ loaded: false, needsAccount: true });
  } finally {
    await core.stop();
  }
});
