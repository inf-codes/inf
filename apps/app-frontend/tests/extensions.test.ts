import { expect, mock, test } from "bun:test";
import {
  type Action,
  type Installation,
  type Json,
  mergeState,
} from "@inf.codes/plugin-sdk";
import {
  fetchApp,
  handleRequest,
  positions,
  publicNodes,
} from "../src/extensions/permissions";

const digest = "a".repeat(64);

function fixture() {
  const state = mergeState({
    local: "mac",
    nodes: {
      mac: {
        online: true,
        snapshot: { revision: 1, plugins: { chats: "private text" } },
      },
      pc: { online: true, snapshot: { revision: 3, plugins: {} } },
      laptop: { online: false, snapshot: null },
    },
  });
  const entry: Installation = {
    manifest: {
      id: "counter",
      version: "1",
      api: 1,
      title: "Counter",
      slot: "chats.widgets",
      methods: ["count"],
      calls: [
        "chats.list",
        "chats.archive",
        "chats.pin",
        "chats.delete",
        "chats.upload",
        "chats.attachment",
        "providers.image",
        "providers.env",
        "providers.set-env",
        "providers.usage",
        "ask-user-question.configure",
        "ask-user-question.dismiss",
        "chat-title-generation.models",
        "chat-title-generation.update",
        "inline-vis.preview",
        "concurrency-limit.configuration",
        "concurrency-limit.update",
        "settings.theme",
        "push-notifications.configure",
        "push-notifications.subscribe",
        "push-notifications.list",
        "push-notifications.read",
        "projects.list",
        "projects.search",
        "projects.file",
        "providers.skills",
        "projects.create",
        "projects.rename",
        "projects.delete",
        "automations.list",
        "inf-control.review",
        "inf-control.confirm",
        "inf-control.decline",
        "inf-control.stop",
        "inf-control.inbox",
        "inf-control.graph",
        "inf-control.configure",
        "worktrees.status",
        "worktrees.list",
        "worktrees.preview",
        "worktrees.confirm",
        "worktrees.result",
        "automations.create",
        "automations.resume",
        "composer-predictions.configure",
        "composer-predictions.models",
        "composer-predictions.show",
        "composer-predictions.ensure",
        "composer-predictions.cancel",
        "composer-predictions.regenerate",
        "composer-predictions.dismiss",
        "computer-use.status",
        "computer-use.route",
        "computer-use.new-chat",
        "computer-use.install",
        "computer-use.check",
        "computer-use.windows",
        "computer-use.extension",
        "computer-use.connect",
        "computer-use.review",
        "computer-use.decide",
        "computer-use.pause",
        "computer-use.resume",
        "computer-use.disconnect",
        "memory.catalog",
        "memory.add",
        "storage.usage",
        "terminal.list",
        "browser.open",
        "browser.input",
        "browser.frame",
        "browser.close",
        "browser.share",
        "browser.revoke",
        "browser.preview",
        "terminal.open",
        "terminal.read",
        "terminal.write",
        "terminal.resize",
        "terminal.rename",
        "terminal.close",
        "plugins.enable",
        "node.view",
        "devices.qr",
        "devices.list",
        "devices.pair",
        "devices.cancel",
        "devices.revoke",
        "devices.profile",
        "devices.phoneProfile",
        "devices.ownPhone",
        "voice.transcribe",
        "voice.transcribeLocal",
        "voice.models",
        "voice.installModel",
        "voice.cancelDownload",
        "voice.removeModel",
        "secrets.request",
        "secrets.details",
        "secrets.submit",
        "secrets.cancel",
        "secrets.status",
        "providers.respond",
        "providers.send",
        "providers.enable",
      ],
    },
    status: "enabled",
    required: false,
    revision: 1,
    writer: "mac",
    sources: ["mac", "pc"],
    digest,
  };
  const dispatch = mock(async (_target: string, _action: Action) => "ok");
  const save = mock((_value: Record<string, Json>) => {});
  const context = {
    state: { ...state, catalog: new Map([["counter", entry]]) },
    dispatch,
  };
  const request = (data: Record<string, Json>) =>
    handleRequest(context, "counter", digest, data, save);
  return { request, entry, dispatch, save, state };
}

test("a frame receives only presence and revision, with calls scoped to the current bundle", async () => {
  const { request, dispatch, state, entry } = fixture();
  expect(publicNodes(state)[0]).toEqual({
    id: "mac",
    online: true,
    revision: 1,
  });
  expect(JSON.stringify(publicNodes(state))).not.toContain("private text");
  const call = { type: "call", plugin: "counter", method: "count" };
  expect(await request(call)).toBe("ok");
  expect(dispatch).toHaveBeenCalledWith("mac", {
    plugin: "counter",
    action: "count",
    payload: null,
  });
  await request({ ...call, plugin: "chats", method: "list", target: "pc" });
  expect(dispatch).toHaveBeenCalledWith("pc", {
    plugin: "chats",
    action: "list",
    payload: null,
  });
  for (const [plugin, method] of [
    ["providers", "env"],
    ["providers", "set-env"],
    ["providers", "usage"],
    ["devices", "qr"],
    ["devices", "list"],
    ["devices", "pair"],
    ["devices", "cancel"],
    ["devices", "revoke"],
    ["devices", "profile"],
    ["devices", "phoneProfile"],
    ["devices", "ownPhone"],
    ["chats", "send"],
    ["chats", "archive"],
    ["chats", "pin"],
    ["chats", "delete"],
    ["chats", "upload"],
    ["chats", "attachment"],
    ["ask-user-question", "configure"],
    ["ask-user-question", "dismiss"],
    ["chat-title-generation", "models"],
    ["chat-title-generation", "update"],
    ["inline-vis", "preview"],
    ["concurrency-limit", "configuration"],
    ["concurrency-limit", "update"],
    ["settings", "theme"],
    ["push-notifications", "configure"],
    ["push-notifications", "subscribe"],
    ["push-notifications", "list"],
    ["push-notifications", "read"],
    ["projects", "list"],
    ["projects", "search"],
    ["projects", "file"],
    ["providers", "skills"],
    ["projects", "create"],
    ["projects", "rename"],
    ["projects", "delete"],
    ["automations", "list"],
    ["inf-control", "review"],
    ["inf-control", "confirm"],
    ["inf-control", "decline"],
    ["inf-control", "stop"],
    ["inf-control", "inbox"],
    ["inf-control", "graph"],
    ["inf-control", "configure"],
    ["worktrees", "status"],
    ["worktrees", "list"],
    ["worktrees", "preview"],
    ["worktrees", "confirm"],
    ["worktrees", "result"],
    ["automations", "create"],
    ["automations", "resume"],
    ["composer-predictions", "configure"],
    ["composer-predictions", "models"],
    ["composer-predictions", "show"],
    ["composer-predictions", "ensure"],
    ["composer-predictions", "cancel"],
    ["composer-predictions", "regenerate"],
    ["composer-predictions", "dismiss"],
    ["computer-use", "status"],
    ["computer-use", "route"],
    ["computer-use", "new-chat"],
    ["computer-use", "install"],
    ["computer-use", "check"],
    ["computer-use", "windows"],
    ["computer-use", "extension"],
    ["computer-use", "connect"],
    ["computer-use", "review"],
    ["computer-use", "decide"],
    ["computer-use", "pause"],
    ["computer-use", "resume"],
    ["computer-use", "disconnect"],
    ["memory", "catalog"],
    ["memory", "add"],
    ["storage", "usage"],
    ["terminal", "list"],
    ["browser", "open"],
    ["browser", "input"],
    ["browser", "frame"],
    ["browser", "close"],
    ["browser", "share"],
    ["browser", "revoke"],
    ["browser", "preview"],
    ["terminal", "open"],
    ["terminal", "read"],
    ["terminal", "write"],
    ["terminal", "resize"],
    ["terminal", "rename"],
    ["terminal", "close"],
    ["plugins", "enable"],
    ["node", "view"],
    ["voice", "transcribe"],
    ["voice", "transcribeLocal"],
    ["voice", "models"],
    ["voice", "installModel"],
    ["voice", "cancelDownload"],
    ["voice", "removeModel"],
    ["secrets", "request"],
    ["secrets", "details"],
    ["secrets", "submit"],
    ["secrets", "cancel"],
    ["secrets", "status"],
    ["providers", "respond"],
    ["providers", "send"],
    ["providers", "enable"],
    ["counter", "run"],
    ["node.view", "run"],
  ]) {
    await expect(request({ ...call, plugin, method })).rejects.toThrow(
      "forbidden",
    );
  }
  for (const target of ["laptop", "unknown", "constructor"])
    await expect(request({ ...call, target })).rejects.toThrow("offline");
  entry.status = "disabled";
  await expect(request(call)).rejects.toThrow("unavailable");
  entry.status = "enabled";
  entry.digest = "b".repeat(64);
  await expect(request(call)).rejects.toThrow("unavailable");
  expect(dispatch).toHaveBeenCalledTimes(2);
});

test("extensions can only send a notification with an explicit grant", async () => {
  const { request, entry, dispatch } = fixture();
  const call = {
    type: "call",
    plugin: "push-notifications",
    method: "send",
    payload: { title: "Test" },
  };
  await expect(request(call)).rejects.toThrow("forbidden");
  entry.manifest.calls.push("push-notifications.send");
  expect(await request(call)).toBe("ok");
  expect(dispatch).toHaveBeenCalledTimes(1);
});

test("settings are bounded and a frame cannot switch its storage identity", async () => {
  const { request, save, entry } = fixture();
  await request({ type: "save", plugin: "other", settings: { details: true } });
  expect(save).toHaveBeenCalledWith({ details: true });
  await expect(
    request({ type: "save", settings: { large: "я".repeat(9000) } }),
  ).rejects.toThrow("too_large");
  entry.status = "disabled";
  await expect(request({ type: "save", settings: {} })).rejects.toThrow(
    "unavailable",
  );
  expect(save).toHaveBeenCalledTimes(1);
});

test("a slot cannot claim a different owner's address or duplicate a child", () => {
  const valid = { name: "details", left: 0, top: 25, width: 340 };
  expect(
    positions([
      valid,
      valid,
      { ...valid, name: "workbench.root" },
      { ...valid, name: "x", top: -8 },
      null,
    ]),
  ).toEqual([valid]);
});

test("a bundle read can recover when one replica goes offline", async () => {
  const dispatch = mock(async (target: string, _action: Action) => {
    if (target === "mac") throw Error("offline");
    return "code";
  });
  expect(await fetchApp(dispatch, "counter", digest, ["mac", "pc"])).toBe(
    "code",
  );
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch).toHaveBeenLastCalledWith("pc", {
    plugin: "plugins",
    action: "bundle",
    payload: { id: "counter", digest },
  });
});
