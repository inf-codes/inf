import { expect, test } from "bun:test";
import type { Translate } from "@inf.codes/ui-runtime";
import {
  type Agent,
  type Computer,
  mentionText,
  moveMentions,
  resolveMentions,
  searchTargets,
  type Target,
  tokens,
} from "./mentions";

const tr: Translate = (key, values) =>
  key.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name]));
const neon: Agent = {
  kind: "agent",
  providerId: "inf.provider-antigravity",
  provider: "Antigravity",
  name: "Gemini Neon",
  model: "gemini-neon",
};
const codex: Agent = {
  kind: "agent",
  providerId: "inf.provider-codex",
  provider: "Codex",
  name: "Codex",
};
const astra: Agent = {
  ...codex,
  name: "GPT-6.3-Astra",
  model: "gpt-6.3-astra",
};
const mac: Computer = {
  kind: "computer",
  id: "laptop",
  name: "MacBook Air",
  online: true,
  current: false,
  fingerprint: "one",
};
const targets: Target[] = [
  codex,
  neon,
  astra,
  mac,
  { ...astra, computer: mac },
];
const parse = (text: string, options: Target[] = targets) =>
  resolveMentions(text, options, undefined, tr);

test("short names resolve models, whole providers and a computer for just the requested step", () => {
  const text =
    "🌞 Посмотри погоду в Туле через @Neon, и сократи сводку до 1 предложения через @Astra на @Macbook.";
  const r = parse(text);
  expect(r.problem).toBe("");
  expect(r.mentions.map((m) => text.slice(m.start, m.end))).toEqual([
    "@Neon",
    "@Astra",
    "@Macbook",
  ]);
  expect(r.steps).toEqual([
    {
      mention: "@Neon",
      offset: text.indexOf("@Neon"),
      providerId: neon.providerId,
      model: "gemini-neon",
    },
    {
      mention: "@Astra",
      offset: text.indexOf("@Astra"),
      providerId: codex.providerId,
      model: "gpt-6.3-astra",
      device: {
        id: "laptop",
        fingerprint: "one",
        mention: "@Macbook",
        offset: text.indexOf("@Macbook"),
      },
    },
  ]);
  expect(parse("Спроси @cOdEx").steps).toEqual([
    {
      offset: 7,
      mention: "@cOdEx",
      providerId: codex.providerId,
      model: undefined,
    },
  ]);
  expect(parse("На @macbook-air через @astra").steps[0].device?.id).toBe(
    mac.id,
  );
  expect(parse("Проверить @gpt-6.3-astra").steps[0].model).toBe(astra.model);
  expect(searchTargets(targets, "AST")[0]).toBe(astra);
  expect(mentionText(astra, "as")).toBe("@Astra");
  expect(parse("@Ast").steps).toEqual([]);
  expect(parse("От @GPT-6.3-Astra?!").steps[0].mention).toBe("@GPT-6.3-Astra");
  const question = "Уже есть сводка от @GPT-6.3-Astra?";
  expect(parse(question).steps).toEqual([
    {
      offset: question.indexOf("@"),
      providerId: codex.providerId,
      model: astra.model,
      mention: "@GPT-6.3-Astra",
    },
  ]);
});

test("explicit choices disambiguate catalog aliases, survive surrounding edits and stay pinned to the chosen computer", () => {
  const second = { ...neon, model: "other-neon", name: "Other Neon" };
  const options = [...targets, second];
  expect(parse("@Neon", options).problem).toContain("@Neon");
  const saved = [{ start: 0, end: 5, target: second }];
  const text = "Спроси @Neon!";
  const withPrefix = text.slice(0, -1);
  const moved = moveMentions(
    withPrefix,
    text,
    moveMentions("@Neon", withPrefix, saved),
  );
  expect(resolveMentions(text, options, moved, tr).steps[0]?.model).toBe(
    "other-neon",
  );
  expect(moveMentions(text, "Спроси @Neo!", moved)).toEqual([]);
  const draft = "@Astra на @Macbook";
  const pinned = parse(draft).mentions;
  const changed = targets.map((t) =>
    t === mac ? { ...mac, fingerprint: "two" } : t,
  );
  expect(resolveMentions(draft, changed, pinned, tr).problem).toContain(
    "@Macbook",
  );
  expect(parse("@Neon на @Macbook").problem).toContain("unavailable");
  expect(
    parse(
      "@Astra @Macbook",
      targets.map((t) => (t === mac ? { ...mac, online: false } : t)),
    ).problem,
  ).toContain("offline");
  expect(parse("@Astra на @missing").problem).toContain("@missing");
  expect(parse("@Macbook").problem).toContain("agent");
  expect(parse("@Astra ".repeat(9)).problem).toContain("8");
});

test("ordinary addresses, files, literal examples and quoted replies do not create subchats", () => {
  const text = [
    "team@Neon.com @dir/@Neon @src/Neon.ts https://example.org/@Neon",
    "> Ask @Neon",
    "  > @Astra",
    "\u0060@Neon\u0060",
    "~~~text",
    "@Astra",
    "~~~",
    "\u0060\u0060\u0060ts",
    "@Neon",
    "\u0060\u0060\u0060",
    "\\@Neon",
  ].join("\n");
  expect(tokens(text)).toEqual([]);
  expect(parse("notify @username only").steps).toEqual([]);
  expect(parse(text + "\n@Neon!").steps).toHaveLength(1);
});
