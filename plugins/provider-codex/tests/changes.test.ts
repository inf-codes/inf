import { expect, test } from "bun:test";
import type { Activity, Input } from "@inf.codes/plugin-sdk/server";
import { parseDiff } from "../../../packages/ui/src/beui/components/agents/file-diff";
import { patchContent, patches, patchFilename } from "../../chat-view/patches";
import codex from "../server";

// Feed the provider the same notifications as a local Codex app server, then
// read the exact activity payload through the chat view's patch adapter.
async function run(...events: Input[]) {
  const host = globalThis as {
    __infCall?: (method: string, input: string) => string;
  };
  const original = host.__infCall;
  const replies = [
    { id: 1, result: {} },
    { id: 2, result: { thread: { id: "thread" } } },
    { id: 3, result: { turn: { id: "turn" } } },
  ];
  events.push({
    method: "turn/completed",
    params: { turn: { id: "turn", status: "completed" } },
  });
  const activities: Activity[] = [];
  host.__infCall = (method, raw) => {
    let value: unknown = null;
    switch (method) {
      case "process.spawn":
        value = { id: "codex", cwd: "/repo" };
        break;
      case "turn.skills":
      case "turn.tools":
        value = [];
        break;
      case "process.read":
        value = replies.shift();
        break;
      case "process.readEvent": {
        const event = events.shift();
        if (!event) throw Error("Unexpected read");
        value = {
          frame: {
            ...event,
            params: {
              threadId: "thread",
              turnId: "turn",
              ...(event.params as Input),
            },
          },
        };
        break;
      }
      case "turn.report":
        if (JSON.parse(raw).activity) activities.push(JSON.parse(raw).activity);
        break;
      case "process.write":
      case "process.stop":
      case "process.cancelWith":
      case "values.get":
      case "values.set":
        break;
      default:
        throw Error(`Unexpected call ${method}`);
    }
    return JSON.stringify({ ok: true, value });
  };
  try {
    await codex("provider.run", {
      turnId: "turn",
      chatId: "chat",
      providerId: "inf.provider-codex",
      text: "hello",
    });
    return activities;
  } finally {
    host.__infCall = original;
  }
}

test("Codex add, delete and update stay separate, named and line-numbered in chat", async () => {
  const update = "@@ -7 +7 @@\n-old\n+new";
  const changes = [
    {
      path: "/repo/changes-preview.md",
      kind: { type: "add" },
      diff: "# Title\r\n\r\n- a list item\r\n++ count\r\n",
    },
    { path: "src/old.ts", kind: { type: "delete" }, diff: "-- count\nlast" },
    {
      path: "src/app.ts",
      kind: { type: "update", move_path: null },
      diff: update,
    },
  ];
  const result = await run(
    { method: "turn/diff/updated", params: { diff: "do not duplicate" } },
    {
      method: "item/completed",
      params: { item: { id: "files", type: "fileChange", changes } },
    },
  );
  expect(result).toHaveLength(1);
  const files = patches(result[0]);
  expect(files.map((file) => patchFilename(file.path))).toEqual([
    "changes-preview.md",
    "old.ts",
    "app.ts",
  ]);
  const diffs = files.map((file) => {
    const { patch } = patchContent(result[0].kind, file.body);
    if (!patch) throw Error(`Expected a patch for ${file.path}`);
    return parseDiff(patch);
  });
  expect(diffs.map((d) => [d.additions, d.deletions])).toEqual([
    [4, 0],
    [0, 2],
    [1, 1],
  ]);
  expect(diffs[0].sections[0].lines.at(-1)).toMatchObject({
    newLine: 4,
    content: "++ count",
  });
  expect(diffs[1].sections[0].lines[1]).toMatchObject({
    oldLine: 1,
    content: "-- count",
  });
  expect(files[2].body).toBe(update);
});

test("only the latest current-turn aggregate fills missing fileChange events", async () => {
  const git = (file: string) =>
    `diff --git a/${file} b/${file}\n@@ -1 +1 @@\n-a\n+b`;
  const result = await run(
    { method: "turn/diff/updated", params: { diff: git("prior.ts") } },
    {
      method: "turn/diff/updated",
      params: { diff: [git("one.ts"), git("two.ts")].join("\n") },
    },
    {
      method: "turn/diff/updated",
      params: { turnId: "stale", diff: git("other.ts") },
    },
  );
  expect(result).toHaveLength(1);
  expect(
    patches(result[0]).map((file) => parseDiff(file.body).sections[0].file),
  ).toEqual(["one.ts", "two.ts"]);
});

test("old changes preserve raw content and only display safe file hints", () => {
  const path = "/repo/changes-preview.md";
  const body = "# Header\n- pending\n+ comment\n  indented";
  const [file] = patches({
    id: "old",
    kind: "Changes",
    title: path,
    detail: `${path}\n${body}`,
  });
  expect(patchFilename(file.path)).toBe("changes-preview.md");
  expect(patchFilename("C:\\work\\index.ts")).toBe("index.ts");
  expect(patchFilename("/repo/../private.ts")).toBeUndefined();
  expect(patchFilename("https://example.com/a.ts")).toBeUndefined();
  expect(
    patchContent("Changes", file.body).lines?.map((row) => row.content),
  ).toEqual(body.split("\n"));
});
