import { expect, mock, test } from "bun:test";
import type { Action, Dispatch, Json } from "@inf.codes/plugin-sdk";
import {
  chunkBytes,
  encodeChunk,
  inlineFile,
  maxBytes,
  messageText,
} from "../chats/attachments";
import { blankDraft, type Draft, submitDraft } from "../chats/model";
import { editDraft, skillScope, submittedSkills } from "../chats/skills";
import { insertFiles, removeFile } from "./inline-files";
import { insertSkill, lookup, projectFile, triggerAt } from "./suggestions";

const target = {
  nodeId: "owner",
  projectId: "project",
  chatId: "one",
  provider: "agent",
};
const scope = skillScope("owner", "project", "agent");
const signal = new AbortController().signal;
const file = { size: 4, version: "e".repeat(64), data: btoa("test") };
const draft: Draft = { text: "🔍 @src/main $te after", status: "idle" };

test("only complete token boundaries open a picker at a collapsed caret", () => {
  for (const text of [
    "dev@example.org",
    "a@project",
    "a$tool",
    "$5",
    "$19.95",
    "$.75",
    "$ 5",
    "$$",
    "$(echo)",
    "@first ",
  ])
    expect(triggerAt(text, text.length)).toBeUndefined();
  expect(triggerAt("@file", null)).toBeUndefined();
  expect(triggerAt("$10", 1)).toBeUndefined();
  expect(triggerAt(draft.text, 12)).toEqual({
    start: 3,
    end: 12,
    kind: "file",
    query: "src/main",
  });
  expect(triggerAt(`${inlineFile}@файл`, 6)?.query).toBe("файл");
  expect(triggerAt("$team:review", 12)?.query).toBe("team:review");
  const name = "a".repeat(256);
  const prefix = "x".repeat(4000);
  expect(triggerAt(`${prefix} @${name}`, 4258)?.query).toBe(name);
  expect(triggerAt(`${prefix}@${name}`, 4257)).toBeUndefined();
  expect(triggerAt(`${prefix} @${name}b`, 4259)).toBeUndefined();
});

test("paths and skill metadata are requested on the owner with mutually exclusive bindings", async () => {
  const calls: Action[] = [];
  const dispatch: Dispatch = async (node, action): Promise<Json> => {
    expect(node).toBe("owner");
    calls.push(action);
    if (action.action === "search")
      return { paths: ["ui/foo.ts", "lib/foo.ts"], truncated: true };
    return {
      supported: true,
      multiple: true,
      skills: [{ name: "team:review", description: "Review code" }],
    };
  };
  const result = await lookup(dispatch, target, "file", "foo");
  expect(result.items.map((item) => item.description)).toEqual([
    "ui/foo.ts",
    "lib/foo.ts",
  ]);
  expect(result.status).toBe("limited");
  const skills = await lookup(
    dispatch,
    { ...target, chatId: undefined },
    "skill",
    "never sent",
  );
  expect(skills.items[0].description).toBe("Review code");
  expect(calls).toEqual([
    {
      plugin: "projects",
      action: "search",
      payload: { chatId: "one", query: "foo" },
    },
    {
      plugin: "providers",
      action: "skills",
      payload: { projectId: "project", id: "agent" },
    },
  ]);
  expect((await lookup(dispatch, { nodeId: "owner" }, "file", "")).status).toBe(
    "noProject",
  );
  expect(
    (await lookup(async () => ({ supported: false }), target, "skill", ""))
      .status,
  ).toBe("unsupportedSkills");
  await expect(
    lookup(async () => ({ paths: ["../escape"] }), target, "file", ""),
  ).rejects.toThrow();
  expect(calls).toHaveLength(2);
});

test("file selection rejects changed, oversized, malformed and stale reads", async () => {
  const read = (part: Json) =>
    projectFile(async () => part, target, "a.ts", blankDraft, signal);
  for (const bad of [
    { ...file, size: maxBytes + 1 },
    { ...file, data: "" },
    { ...file, data: btoa("a\0bc") },
    null,
  ])
    await expect(read(bad)).rejects.toThrow();
  const first = {
    size: chunkBytes + 4,
    data: encodeChunk(new Uint8Array(chunkBytes).fill(97)),
    version: "a".repeat(64),
  };
  let calls = 0;
  await expect(
    projectFile(
      async () => (++calls === 1 ? first : { ...file, size: first.size }),
      target,
      "a.ts",
      draft,
      signal,
    ),
  ).rejects.toThrow("fileRead");
  const cancel = new AbortController();
  const stale = mock(async () => {
    cancel.abort();
    return first;
  });
  await expect(
    projectFile(stale, target, "a.ts", draft, cancel.signal),
  ).rejects.toThrow();
  expect(stale).toHaveBeenCalledTimes(1);
});

function requiredTrigger(text: string, caret: number) {
  const match = triggerAt(text, caret);
  if (!match) throw Error("Missing trigger");
  return match;
}

test("repeated selections survive edits, file renumbering and removal without turning manual text into skills", async () => {
  const files = await projectFile(
    async () => file,
    target,
    "src/main.ts",
    draft,
    signal,
  );
  const picked = insertFiles(draft, requiredTrigger(draft.text, 12), files);
  const blocked = mock(async () => null);
  for (const [node, project] of [
    ["owner", "other"],
    ["other", "project"],
  ]) {
    expect(
      await submitDraft(
        blocked,
        node,
        null,
        picked,
        () => {},
        undefined,
        project,
      ),
    ).toBe(picked);
  }
  expect(blocked).not.toHaveBeenCalled();
  expect(picked.text).toBe(`🔍 ${inlineFile} $te after`);
  const one = insertSkill(
    picked,
    requiredTrigger(picked.text, 8),
    "team:test",
    scope,
  );
  expect(one.next.text.slice(one.caret)).toBe("after");
  const typed = editDraft(one.next, `${one.next.text} $`);
  const two = insertSkill(
    typed,
    requiredTrigger(typed.text, typed.text.length),
    "more",
    scope,
  ).next;
  const before = editDraft(two, `$manual ${two.text}`);
  const prompt = messageText(before);
  expect(prompt).toBe("$manual 🔍 [File #1] $team:test after $more ");
  expect(submittedSkills(before)).toEqual([
    { name: "team:test", start: prompt.indexOf("$team") },
    { name: "more", start: prompt.indexOf("$more") },
  ]);
  const removed = removeFile(before, 0);
  const changed = editDraft(
    removed,
    removed.text.replace("$team:test", "edited"),
  );
  expect(submittedSkills(changed)).toEqual([
    { name: "more", start: changed.text.indexOf("$more") },
  ]);
  expect(
    editDraft(changed, changed.text.replace("$more", "")).skills,
  ).toBeUndefined();
  const dispatch = mock(async () => null);
  expect(
    await submitDraft(
      dispatch,
      "other",
      null,
      changed,
      () => {},
      undefined,
      "project",
    ),
  ).toBe(changed);
  expect(dispatch).not.toHaveBeenCalled();
});
