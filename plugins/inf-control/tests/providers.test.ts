import { afterEach, expect, test } from "bun:test";
import manifest from "../plugin.json";
import control from "../server";

const id = "inf.provider-antigravity";
const model = { id: "test-model", name: "Fast model" };
const host = globalThis as {
  __infCall?: (method: string, input: string) => string;
};
const original = host.__infCall;
afterEach(() => {
  host.__infCall = original;
});

// Exercise the real request and tool handlers without launching a provider.
function setup(enabled = true, configured = true) {
  const calls: string[] = [];
  const preferences: unknown[] = [];
  const chat = { id: "source", workspaceId: "workspace", title: "Coordinator" };
  const handlers: Record<string, unknown> = {
    "runtime.sessionId": "session",
    "db.get": { id: "key", scope: "local", epoch: 0 },
    "db.run": { changes: 1 },
    "providers.list": [{ id, name: "Antigravity", enabled, configured }],
    "chats.get": chat,
    "chats.list": [chat],
    "chats.create": { ...chat, id: "worker", title: "Worker" },
    "projects.list": [{ id: "project", name: "Test" }],
    "workspaces.list": [{ id: "workspace", projectId: "project" }],
    "turns.last": null,
    "turns.get": { id: "turn", status: "running" },
  };
  host.__infCall = (method, raw) => {
    let value = handlers[method];
    if (method === "rpc.call") {
      const request = JSON.parse(raw);
      const target = `${request.plugin}/${request.method}`;
      if (!manifest.permissions.includes(`rpc:${target}`))
        throw Error(`Missing permission for ${target}`);
      if (target === "inf.conversation/getProvider")
        value = { providerId: "inf.provider-codex", revision: 1 };
      else if (target === "inf.conversation/setProvider") {
        preferences.push(request.params);
        value = { revision: 1 };
      } else {
        calls.push(target);
        value = { models: [{ ...model, default: true }] };
      }
    }
    if (value === undefined) throw Error(`Unexpected call: ${method}`);
    return JSON.stringify({ ok: true, value });
  };
  const request = (args: Record<string, string>) =>
    control("request", { chatId: chat.id, arguments: args });
  return { request, calls, preferences };
}

test("Inf Control reads Antigravity's catalog and saves the selected model for a new worker", async () => {
  const { request, calls, preferences } = setup();
  expect(await request({ action: "providers" })).toMatchObject({
    items: [{ id, name: "Antigravity" }],
  });
  expect(
    await request({ action: "models", provider: "antigravity", query: "FAST" }),
  ).toMatchObject({ items: [model] });
  expect(
    await request({
      action: "create",
      title: "Worker",
      provider: id,
      model: model.id,
    }),
  ).toMatchObject({ status: "created" });
  await expect(
    request({
      action: "create",
      title: "Unknown",
      provider: id,
      model: "unlisted",
    }),
  ).rejects.toMatchObject({ code: "model_unavailable" });
  expect(calls).toEqual(Array(3).fill(`${id}/catalog`));
  expect(preferences).toEqual([
    { chatId: "worker", providerId: id, model: model.id, expectedRevision: 0 },
  ]);
});

test("unconfigured and disabled Antigravity instances cannot supply a model", async () => {
  for (const [enabled, configured] of [
    [false, true],
    [true, false],
  ]) {
    const { request, calls } = setup(enabled, configured);
    expect(await request({ action: "providers" })).toMatchObject({ items: [] });
    await expect(
      request({ action: "models", provider: id }),
    ).rejects.toMatchObject({ code: "provider_unavailable" });
    expect(calls).toEqual([]);
  }
});

test("an Antigravity turn reuses its own model list without opening another session", async () => {
  const { calls } = setup();
  const sessionModel = { id: "in-session", name: "Active model" };
  expect(
    await control("tool.run", {
      turnId: "turn",
      chatId: "source",
      providerId: id,
      callId: "models",
      models: [sessionModel],
      fallback: true,
      arguments: { action: "models" },
    }),
  ).toMatchObject({ items: [sessionModel] });
  expect(calls).toEqual([]);
});
