import { afterEach, expect, test } from "bun:test";
import manifest from "../plugin.json";
import server from "../server";

const host = globalThis as {
  __infCall?: (method: string, input: string) => string;
};
const saved = host.__infCall;
afterEach(() => {
  host.__infCall = saved;
});

function mock(chat: object, read: object) {
  const calls: unknown[] = [];
  host.__infCall = (method, input) => {
    calls.push([method, JSON.parse(input)]);
    if (method === "chats.get")
      return JSON.stringify({ ok: true, value: chat });
    if (method === "files.read") return JSON.stringify(read);
    throw Error("Unexpected host call");
  };
  return calls;
}

const chat = { id: "c", workspaceId: "actual" };
const params = { chatId: "c", file: "reports/results.md" };

test("workspace comes only from the host chat and the UI receives no host metadata", async () => {
  for (const [file, format] of [
    ["reports/results.md", "markdown"],
    ["chart.html", "html"],
  ]) {
    const calls = mock(chat, {
      ok: true,
      value: { path: file, content: "example", revision: "abc" },
    });
    expect(await server("preview", { chatId: "c", file })).toEqual({
      format,
      content: "example",
    });
    expect(calls).toEqual([
      ["chats.get", { chatId: "c" }],
      ["files.read", { workspaceId: "actual", path: file }],
    ]);
  }
});

test("no host calls on malformed requests or user-supplied workspace overrides", async () => {
  const calls = mock(chat, {});
  for (const input of [
    {},
    { ...params, file: "../secrets.html" },
    { ...params, file: "readme.md.exe" },
    { ...params, chatId: " " },
    { ...params, workspaceId: "another" },
    { ...params, source: "thread-storage" },
    { ...params, height: 90 },
    { ...params, chatId: "x".repeat(257) },
  ])
    await expect(server("preview", input)).rejects.toMatchObject({
      code: "invalid_params",
    });
  expect(calls).toEqual([]);
});

test("reject a missing or mismatched chat before reading a workspace", async () => {
  for (const item of [{ id: "c" }, { ...chat, id: "x" }]) {
    const calls = mock(item, {});
    await expect(server("preview", params)).rejects.toMatchObject({
      code: "no_workspace",
    });
    expect(calls).toEqual([["chats.get", { chatId: "c" }]]);
  }
});

test("preserve Core refusal and reject oversized, binary and substituted results", async () => {
  for (const code of ["permission_denied", "file_limit", "unsupported"]) {
    mock(chat, { ok: false, error: { code, message: "Unavailable" } });
    await expect(server("preview", params)).rejects.toMatchObject({ code });
  }
  for (const value of [
    { path: "different.md", content: "hello" },
    { path: params.file, content: "\0" },
    { path: params.file, content: "a".repeat(128 * 1024 + 1) },
  ]) {
    mock(chat, { ok: true, value });
    await expect(server("preview", params)).rejects.toMatchObject({
      code: "invalid_file",
    });
  }
});

test("instruction-only skill grants no model-facing RPC and no write or network privileges", async () => {
  expect(manifest.optional).toBe(true);
  expect(manifest.permissions).toEqual([
    "skills.provide",
    "chats.read",
    "files.read",
  ]);
  expect(manifest.methods).toEqual(["preview"]);
  expect(manifest.requires.slots).toEqual([
    "chat.widgets/v1",
    "chat.selection.actions/v1",
  ]);
  const skill = await Bun.file(
    import.meta.dir + "/../" + manifest.skills[0],
  ).text();
  const header = Bun.YAML.parse(skill.split("---")[1]);
  expect(header).toMatchObject({
    name: "inline-vis",
    description: expect.stringContaining("Visualize"),
  });
  expect(header).not.toHaveProperty("method");
  expect(skill).toContain("::inline-vis{file=");
});
