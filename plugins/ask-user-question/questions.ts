import {
  type Input,
  PluginError,
  type Question,
  text,
} from "@inf.codes/plugin-sdk/server";

function invalid(message: string): never {
  throw new PluginError("invalid_params", message);
}

function object(value: unknown, fields: string[], name: string): Input {
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalid(`Expected an object for ${name}.`);
  if (Object.keys(value).some((key) => !fields.includes(key)))
    invalid(
      `Unexpected field in ${name}. Allowed fields are ${fields.join(", ")}.`,
    );
  return value as Input;
}

// QuickJS has no TextEncoder. Core measures serialized forms and individual
// answers in UTF-8 bytes, including non-ASCII labels and escaped newlines.
function bytes(value: string) {
  let size = 0;
  for (const char of value) {
    const code = char.charCodeAt(0);
    size += char.length === 2 ? 4 : code < 128 ? 1 : code < 2048 ? 2 : 3;
  }
  return size;
}

function field(value: unknown, index: number) {
  const row = object(
    value,
    ["question", "header", "multiSelect", "options"],
    "question",
  );
  const prompt = text(row, "question").trim();
  const shortLabel = text(row, "header").trim();
  const { options, multiSelect = false } = row;
  if (typeof multiSelect !== "boolean")
    invalid("multiSelect must be a boolean.");
  if (!Array.isArray(options) || options.length > 4)
    invalid("Provide 2–4 options per question.");
  if (options.length < 2)
    invalid(
      "No questions were shown. Omit questions with fewer than two real choices. Do not invent a filler option.",
    );

  const id = `q${index}`;
  const labels = new Set<string>();
  return {
    id,
    prompt,
    shortLabel,
    multiSelect,
    allowFreeText: true,
    required: true,
    options: options.map((item) => {
      const option = object(
        item,
        ["label", "description", "preview"],
        "option",
      );
      const label = text(option, "label").trim();
      const description = text(option, "description").trim();
      if (bytes(label) > 4096) invalid("Each option label must fit in 4 KiB.");
      if (labels.has(label))
        invalid("Use distinct option labels within each question.");
      labels.add(label);
      const raw = option.preview;
      if (raw !== undefined && (typeof raw !== "string" || raw.length > 4096))
        invalid("Each preview must be text of at most 4096 characters.");
      const preview = multiSelect ? undefined : raw?.trim();
      return {
        // Core receives selections and typed answers in the same string array.
        // Use the visible label so typing an internal ID cannot change the answer.
        value: label,
        label,
        description,
        ...(preview && { preview }),
      };
    }),
  } satisfies Question;
}

export function form(input: Input) {
  const { questions: rows } = object(input, ["questions"], "tool input");
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 10)
    invalid("Provide 1–10 questions.");
  const questions = rows.map(field);
  if (new Set(questions.map((q) => q.prompt)).size !== questions.length)
    invalid("Use a different prompt for each question.");
  if (bytes(JSON.stringify(questions)) > 32768)
    invalid(
      "The form exceeds 32 KiB. Shorten the questions or remove previews.",
    );
  return {
    question:
      questions.length === 1
        ? questions[0].shortLabel
        : `${questions.length} questions`,
    questions,
  };
}

function invalidResponse(): never {
  throw new PluginError(
    "invalid_response",
    "The form did not return a valid answer for every question.",
  );
}

export function toolResult(
  questions: ReturnType<typeof form>["questions"],
  values: Record<string, string[]>,
) {
  if (
    !values ||
    typeof values !== "object" ||
    Array.isArray(values) ||
    Object.keys(values).length !== questions.length
  )
    invalidResponse();

  // Prompts are model text, including potential keys such as "__proto__".
  const answers: Record<string, string> = Object.create(null);
  const annotations: Record<string, { preview?: string; notes?: string }> =
    Object.create(null);
  let response: string | undefined;
  for (const q of questions) {
    const parts = values[q.id];
    if (
      !Array.isArray(parts) ||
      !parts.length ||
      parts.length > (q.multiSelect ? q.options.length + 1 : 1) ||
      new Set(parts).size !== parts.length
    )
      invalidResponse();

    // Inf sends option values plus at most one unmatched string for Other.
    const labels: string[] = [];
    let custom: string | undefined;
    let preview: string | undefined;
    for (const part of parts) {
      if (typeof part !== "string" || !part.trim() || bytes(part) > 4096)
        invalidResponse();
      const choice = q.options.find((item) => item.value === part);
      if (choice) {
        labels.push(choice.label);
        preview = choice.preview;
      } else {
        if (custom !== undefined) invalidResponse();
        custom = part.trim();
      }
    }
    answers[q.prompt] = [labels.join(", "), custom].filter(Boolean).join("; ");
    const notes = labels.length ? custom : undefined;
    if (notes || preview)
      annotations[q.prompt] = {
        ...(preview && { preview }),
        ...(notes && { notes }),
      };
    if (questions.length === 1 && !labels.length) response = custom;
  }
  return {
    questions: questions.map((q) => ({
      header: q.shortLabel,
      question: q.prompt,
      multiSelect: q.multiSelect,
      options: q.options.map(({ value: _, ...option }) => option),
    })),
    answers,
    ...(response && { response }),
    ...(Object.keys(annotations).length && { annotations }),
  };
}
