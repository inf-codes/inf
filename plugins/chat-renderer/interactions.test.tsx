import { expect, mock, test } from "bun:test";
import { i18n, registerTranslations } from "@inf.codes/i18n";
import type { Action } from "@inf.codes/plugin-sdk";
import type { ChatService, Question, Turn } from "@inf.codes/plugin-sdk/chat";
import { renderToStaticMarkup } from "react-dom/server";
import {
  answerAction,
  Permissions,
  QuestionPanel,
  submitInteraction,
} from "./interactions";
import en from "./locales/en.json";
import ru from "./locales/ru.json";

const emit: ChatService["action"] = (action, payload) => ({
  plugin: "test-agent",
  action,
  payload,
});

registerTranslations("chat-renderer", { en, ru });
const label = (key: string) => i18n.t(key, { ns: "chat-interactions" });

const field = {
  id: "platform",
  prompt: "Where to build?",
  required: true,
  allowFreeText: false,
  multiSelect: false,
  options: [
    { label: "Computer", value: "desktop", description: "Use this device" },
    { label: "Phone", value: "mobile" },
  ],
};
const question: Question = { id: "request", questions: [field] };
const turn: Turn = {
  id: "turn",
  status: "waiting",
  choice: { provider: "codex" },
  thinking: "",
  text: "",
  tools: [],
  permissions: [],
};
const permission = {
  id: "operation",
  tool: "Edit",
  description: `Edit <draft>?\n${"x".repeat(1000)} & end`,
};
const props = {
  action: emit,
  nodeId: "machine",
  chatId: "thread",
  online: true,
  dispatch: mock(async () => true),
};
const decide = (allow: boolean) =>
  emit("respond", {
    id: "thread",
    turnId: "turn",
    permissionId: permission.id,
    allow,
  });
const allow = decide(true);
const deny = decide(false);

test("only explicit single-use decisions are offered with the full description", () => {
  const request = { ...turn, permissions: [permission] };
  const html = renderToStaticMarkup(<Permissions {...props} turn={request} />);
  expect(html).toContain(`Edit &lt;draft&gt;?\n${"x".repeat(1000)} &amp; end`);
  expect(html).toContain(i18n.t("allow", { ns: "chat-renderer" }));
  expect(html).toContain(i18n.t("deny", { ns: "chat-renderer" }));
  expect(html.match(/<button\b/g)).toHaveLength(2);
  expect(html).toContain("aria-label=");
  expect(props.dispatch).not.toHaveBeenCalled();
});

test("questions render radio, checkbox, and free text fields with optional skip", () => {
  const render = (input: Question["questions"][number]) =>
    renderToStaticMarkup(
      <QuestionPanel
        {...props}
        turn={{ ...turn, question: { ...question, questions: [input] } }}
      />,
    );
  const radio = render(field);
  expect(radio).toContain(field.prompt);
  expect(radio).toContain("Use this device");
  expect(radio).toContain('role="radio"');
  expect(radio).toContain(label("submit"));
  expect(radio).not.toContain(label("skipAndSubmit"));
  const multi = render({
    ...field,
    multiSelect: true,
    required: false,
    allowFreeText: true,
  });
  expect(multi).toContain('role="checkbox"');
  expect(multi).toContain(label("multiple"));
  expect(multi).toContain(label("custom"));
  expect(multi).toContain(label("skipAndSubmit"));
  expect(render({ ...field, options: [], allowFreeText: true })).toContain(
    label("answer"),
  );
  expect(props.dispatch).not.toHaveBeenCalled();
});

test("old prompts disappear outside waiting and offline actions stay disabled", () => {
  const input = { ...turn, question, permissions: [permission] };
  for (const status of [
    "running",
    "cancelling",
    "cancelled",
    "completed",
    "failed",
    "interrupted",
  ] as const) {
    expect(
      renderToStaticMarkup(
        <>
          <Permissions {...props} turn={{ ...input, status }} />
          <QuestionPanel {...props} turn={{ ...input, status }} />
        </>,
      ),
    ).toBe("");
  }
  const offline = renderToStaticMarkup(
    <>
      <Permissions {...props} online={false} turn={input} />
      <QuestionPanel {...props} online={false} turn={input} />
    </>,
  );
  expect(offline.match(/<fieldset[^>]*disabled/g)).toHaveLength(2);
  expect(offline).toContain(i18n.t("notConnected", { ns: "chat-renderer" }));
});

test("the timeline shows permissions only and the native panel never duplicates plugin questions", () => {
  const input = { ...turn, question, permissions: [permission] };
  const html = renderToStaticMarkup(<Permissions {...props} turn={input} />);
  expect(html).not.toContain(field.prompt);
  expect(html).toContain("Edit &lt;draft&gt;");
  const plugin = { id: "ask-user-question" as const, expiresAt: 123 };
  const extra = { ...input, question: { ...question, plugin } };
  expect(renderToStaticMarkup(<QuestionPanel {...props} turn={extra} />)).toBe(
    "",
  );
});

test("answers carry provider values, trimmed custom text and only answered fields", () => {
  const fields: Question = {
    ...question,
    questions: [
      field,
      { ...field, id: "multi", multiSelect: true, allowFreeText: true },
      { ...field, id: "notes", options: [], allowFreeText: true },
      { ...field, id: "omit", required: false },
    ],
  };
  const action = answerAction(
    "thread",
    "turn",
    fields,
    {
      platform: { selected: ["desktop"] },
      multi: { selected: ["mobile", "desktop"], custom: "  Other  " },
      notes: { selected: [], custom: "  Keep it local  " },
      omit: { selected: [] },
    },
    emit,
  );
  expect(action).toEqual({
    action: {
      plugin: "test-agent",
      action: "answer",
      payload: {
        id: "thread",
        turnId: "turn",
        questionId: "request",
        answers: {
          platform: { selected: ["desktop"] },
          multi: { selected: ["mobile", "desktop"], freeText: "Other" },
          notes: { selected: [], freeText: "Keep it local" },
        },
      },
    },
  });
  expect(
    answerAction(
      "thread",
      "turn",
      { ...question, questions: [{ ...field, required: false }] },
      {},
      emit,
    ),
  ).toMatchObject({ action: { payload: { answers: {} } } });
});

test("invalid, ambiguous, or oversized answers cannot be sent", () => {
  for (const answer of [
    { selected: [] },
    { selected: ["forged"] },
    { selected: ["mobile", "desktop"] },
    { selected: ["mobile", "mobile"] },
    { selected: [], custom: "No" },
    { selected: ["mobile"], custom: "No" },
  ]) {
    expect(
      answerAction("thread", "turn", question, { platform: answer }, emit),
    ).toEqual({ error: "invalid", index: 0 });
  }
  const fields = Array.from({ length: 8 }, (_, index) => ({
    ...field,
    id: String(index),
    allowFreeText: true,
  }));
  const reply = (custom: string) =>
    answerAction(
      "thread",
      "turn",
      { ...question, questions: fields },
      Object.fromEntries(
        fields.map(({ id }) => [id, { selected: [], custom }]),
      ),
      emit,
    );
  expect(reply("🍏".repeat(1025))).toMatchObject({ error: "tooLong" });
  expect(reply("x".repeat(4096))).toMatchObject({ error: "tooLarge" });
});

test("a second click or a remount cannot resubmit a pending or ambiguous decision", async () => {
  for (const reason of [
    "outcome_unknown",
    new Error("outcome_unknown"),
    false,
  ]) {
    const dispatch = mock(async (_nodeId: string, _action: Action) => {
      if (reason) throw reason;
      return false;
    });
    const request = { ...props, dispatch, requestKey: "pending" };
    const pending = submitInteraction(request, allow, "approved");
    expect(submitInteraction(request, deny, "denied")).toBe(pending);
    expect(await pending).toBe("uncertain");
    expect(await submitInteraction(request, deny, "denied")).toBe("uncertain");
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(props.nodeId, allow);
  }
});

test("only explicit retry after a confirmed failure can send a new decision", async () => {
  const dispatch = mock(async () => true).mockRejectedValueOnce("unavailable");
  const request = { ...props, dispatch, requestKey: "decision" };
  expect(
    await submitInteraction({ ...request, online: false }, deny, "denied"),
  ).toBe("failed");
  expect(dispatch).not.toHaveBeenCalled();
  expect(await submitInteraction(request, deny, "denied")).toBe("failed");
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(await submitInteraction(request, deny, "denied")).toBe("denied");
  expect(dispatch).toHaveBeenCalledTimes(2);
});
