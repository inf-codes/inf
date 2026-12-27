import { expect, test } from "bun:test";
import type { ChatService } from "@inf.codes/plugin-sdk/chat";
import { answerAction } from "../chat-renderer/interactions";
import { official } from "../index";
import { readQuestion } from "../providers/model";
import plugin from "./index";

const field = {
  id: "q0",
  prompt: "Choose a layout",
  shortLabel: "Layout",
  required: true,
  allowFreeText: true,
  multiSelect: false,
  options: [
    {
      label: "List",
      value: "q0o0",
      description: "Compact",
      preview: "**Example**",
    },
    {
      label: "Grid",
      value: "q0o1",
      description: "Show pictures",
      preview: "Example grid",
    },
  ],
};
const card = {
  id: "form",
  plugin: { id: plugin.id, expiresAt: 1800000 },
  questions: [field],
};
const action: ChatService["action"] = (action, payload) => ({
  plugin: "providers",
  action,
  payload,
});

test("the built-in question tool and the catalog agree on the switch and the composer slot", () => {
  expect(plugin.optional).toBe(true);
  expect(plugin.slot).toBe("chats.widgets");
  expect(plugin.settings[0].id).toBe("questions");
  expect(
    official.find(({ manifest }) => manifest.id === plugin.id),
  ).toMatchObject({
    status: "enabled",
    required: false,
    digest: null,
    manifest: {
      slot: plugin.slot,
      methods: ["configure", "dismiss"],
      calls: ["providers.answer"],
    },
    listing: { source: "builtin:ask-user-question" },
  });
});

test("only single-choice previews within the contract reach the panel", () => {
  expect(readQuestion(card)).toEqual(card);
  const many = readQuestion({
    ...card,
    questions: [{ ...field, multiSelect: true }],
  });
  expect(many?.questions[0].options[0].preview).toBeUndefined();
  const long = readQuestion({
    ...card,
    questions: [
      {
        ...field,
        options: [
          { ...field.options[0], preview: "🟢".repeat(2049) },
          field.options[1],
        ],
      },
    ],
  });
  expect(long?.questions[0].options[0].preview).toBeUndefined();
  expect(readQuestion({ ...card, questions: [field, field] })).toEqual({
    ...card,
    questions: [],
  });
  expect(
    readQuestion({ ...card, plugin: { id: plugin.id, expiresAt: -1 } }),
  ).toBeUndefined();
  expect(
    readQuestion({ ...card, plugin: { id: "bad id", expiresAt: 1 } }),
  ).toBeUndefined();
});

test("notes can accompany one selected choice only for plugin questions", () => {
  const question = readQuestion(card);
  if (!question) throw Error("missing question");
  const send = (selected: string[], custom: string, native = false) =>
    answerAction(
      "chat",
      "turn",
      native ? { ...question, plugin: undefined } : question,
      { q0: { selected, custom } },
      action,
    );
  expect(send(["q0o0"], "  note  ")).toEqual({
    action: action("answer", {
      id: "chat",
      turnId: "turn",
      questionId: "form",
      answers: { q0: { selected: ["q0o0"], freeText: "note" } },
    }),
  });
  expect(send(["q0o0", "q0o1"], "note")).toEqual({
    error: "invalid",
    index: 0,
  });
  expect(send(["q0o0"], "note", true)).toEqual({ error: "invalid", index: 0 });
  expect(send([], "Я".repeat(4096))).toHaveProperty("action");
  expect(send([], "Я".repeat(4097))).toEqual({
    error: "tooManyCharacters",
    index: 0,
  });
});
