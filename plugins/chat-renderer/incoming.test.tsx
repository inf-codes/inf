import { expect, test } from "bun:test";
import { registerTranslations } from "@inf.codes/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { readPage } from "../chats/model";
import { AnnotatedText } from "./attachments";
import { IncomingMessage } from "./incoming";
import en from "./locales/en.json";
import ru from "./locales/ru.json";

registerTranslations("chat-renderer", { en, ru });

const origin = {
  title: "Review <team>",
  taskId: "1234567890abcdef1234567890abcdef",
  senderId: "other-chat",
};

test("only a user record with owner-provided provenance is an incoming message", () => {
  const prompt = {
    role: "user",
    text: `From chat ${origin.title}\nTask ${origin.taskId}`,
    createdAt: 1,
  };
  const { messages } = readPage({
    hasMore: false,
    messages: [
      { ...prompt, id: 1 },
      { ...prompt, id: 2, origin: { title: origin.title } },
      { ...prompt, id: 3, role: "assistant", origin },
      { ...prompt, id: 4, origin },
    ],
  });
  expect(messages.map((message) => message.origin)).toEqual([
    undefined,
    undefined,
    undefined,
    origin,
  ]);
  expect(messages[3].role).toBe("user");
});

test("a closed delivery hides the body and task, and opening keeps text inert", () => {
  const text = [
    "Check this example:",
    "",
    "[open](javascript:alert(1))",
    "<img src='https://example.test/'>",
    'genui {"display_automation":{"automation_id":"Automation_1"}}',
  ].join("\n");
  const entry = { id: 1, role: "user" as const, origin, text, createdAt: 1 };
  const render = (open: boolean) =>
    renderToStaticMarkup(
      <IncomingMessage
        origin={origin}
        text={text}
        open={open}
        onToggle={() => {}}
      >
        <AnnotatedText entry={entry} />
      </IncomingMessage>,
    );
  const closed = render(false);
  expect(closed).toContain("Review &lt;team&gt;");
  expect(closed).toContain('aria-expanded="false"');
  expect(closed).not.toContain("Check this example");
  expect(closed).not.toContain(origin.taskId.slice(0, 8));

  const opened = render(true);
  expect(opened).toContain('aria-expanded="true"');
  expect(opened).toContain(
    "Check this example:\n\n[open](javascript:alert(1))",
  );
  expect(opened).toContain("&lt;img");
  expect(opened).toContain("display_automation");
  expect(opened).not.toMatch(/<(a|img|iframe|script)\b/);
  expect(opened).toContain(origin.taskId.slice(0, 8));
});
