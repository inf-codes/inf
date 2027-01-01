import { expect, test } from "bun:test";
import { translator } from "@inf.codes/ui-runtime";
import { describeFailure as describe } from "../failure";
import en from "../locales/errors.en.json";
import ru from "../locales/errors.ru.json";

function describeFailure(error: string | null, russian: boolean) {
  const locale = russian ? "ru" : "en";
  return describe(error, { locale, t: translator({ en, ru }, locale) });
}

const timeout = "process_timeout: Native operation exceeded its deadline";

test("timeouts use the recorded duration and never guess a limit for old history", () => {
  expect(describeFailure(timeout, false)).toMatchObject({
    title: "The agent ran out of time",
    hint: expect.stringContaining("Review"),
  });
  expect(
    describeFailure(`${timeout} (timeoutMs=172799860)`, true).title,
  ).toContain("48 часов");
  expect(
    describeFailure(`${timeout} (timeoutMs=300000)`, false).title,
  ).toContain("5 minutes");
  expect(describeFailure(`${timeout} (timeoutMs=1000)`, true).title).toContain(
    "1 секунда",
  );
  expect(describeFailure(`${timeout} (timeoutMs=0)`, false)).toEqual(
    describeFailure(timeout, false),
  );
  expect(
    describeFailure("plugin_timeout: Plugin exceeded its deadline", false)
      .title,
  ).toContain("plugin");
  expect(describeFailure("timeout: Interaction expired", false).hint).toContain(
    "new message",
  );
});

test("connection, output and account failures have different recovery steps", () => {
  expect(describeFailure("response_interrupted", true)).toEqual({
    title: "Связь прервалась во время ответа",
    hint: expect.stringContaining("Проверьте"),
  });
  for (const [source, action] of [
    [
      "binary_untrusted: No matching owner-approved binary",
      "Settings → Providers",
    ],
    [
      "process_output: Process output was invalid or exceeded the allowed size",
      "relevant lines",
    ],
    ["plugin_limit: Invalid or excessive host calls", "smaller steps"],
    ["codex_stopped: Codex usage limit reached", "limit to reset"],
    ["codex_stopped: This thread has reached its context limit", "new chat"],
    [
      "codex_stopped: This thread has reached its context limit. Send /compact to compress the history.",
      "/compact",
    ],
    ["codex_stopped: Codex could not compact this thread", "new chat"],
    [
      "codex_error: Codex rejected thread/start. Check sign-in in Settings → Providers",
      "Settings → Providers",
    ],
  ] as const) {
    expect(describeFailure(source, false).hint).toContain(action);
  }
});

test("preserves plain notices and delivery warnings without showing raw diagnostics", () => {
  expect(describeFailure("Provider offline", false).title).toBe(
    "Provider offline",
  );
  const notice =
    "Delivery is uncertain. Check recent messages before sending again.";
  expect(describeFailure(`dots_transport: ${notice}`, false).title).toBe(
    notice,
  );
  for (const error of [
    null,
    "",
    "unknown_code: <script>test()</script>",
    "Error\nstack trace",
  ]) {
    expect(describeFailure(error, true).title).toBe("Агент не завершил задачу");
  }
});
