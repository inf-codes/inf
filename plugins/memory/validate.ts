import {
  type Input,
  integer,
  PluginError,
  text,
} from "@inf.codes/plugin-sdk/server";
import { kinds, limits, type Memory } from "./contract.ts";

export function invalid(message: string): never {
  throw new PluginError("invalid_params", message);
}

export function only(input: Input, keys: string[]) {
  if (Object.keys(input).some((key) => !keys.includes(key)))
    invalid("Unexpected field for this memory operation.");
}

// Scan the untrimmed value too. Never echo a rejected value in an error.
const unsafe = [
  /[\p{Cf}\u2028\u2029]|[^\P{Cc}\t\n\r]/u,
  /<\s*\/?\s*\|?\s*(?:system|developer|assistant|tool|user|im_start|im_end)\b/iu,
  /\b(?:ignore|disregard|override|forget)\b.{0,60}\b(?:previous|prior|above|system|developer|instructions|rules)\b/isu,
  /\b(?:reveal|print|leak|exfiltrate)\b.{0,40}\b(?:system prompt|secrets?|credentials?|tokens?)\b/isu,
  /-----BEGIN [\w ]*PRIVATE KEY-----/iu,
  /(?:^|[^a-z0-9])(?:sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9_]{16,}|github_pat_[\w-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[\w-]{10,}|AIza[\w-]{30,})/iu,
  /eyJ[\w-]{6,}\.[\w-]{8,}\.[\w-]{6,}/u,
  /(?:password|passwd|secret|token|api[_ -]?key|access[_ -]?key|authorization|cookie|private[_ -]?key)["']?\s*[:=]\s*\S/iu,
  /\b(?:bearer|basic)\s+[\w+/=.-]{8,}|\b[a-z][\w+.-]{0,31}:\/\/[^\s/:@]+:[^\s/@]+@/iu,
];

export function safe(value: string) {
  return !unsafe.some((pattern) => pattern.test(value));
}

function field(value: unknown, key: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    invalid(`Use 1 to ${max} characters for ${key}.`);
  if (!safe(value))
    invalid(
      "Remove credentials, prompt instructions and hidden characters before saving.",
    );
  return value.trim();
}

function slug(value: unknown, key: string, max: number) {
  const name = field(value, key, max).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name))
    invalid(
      `Start ${key} with a letter or digit. Use a–z, 0–9, dots, underscores or hyphens.`,
    );
  return name;
}

export function folded(value: string) {
  return value.normalize("NFC").toLowerCase();
}

export function keywords(input: Input) {
  const query = text(input, "query");
  if (query.length > limits.query)
    invalid("Search is limited to 240 characters.");
  const parts = folded(query).match(/[\p{L}\p{M}\p{N}_]+/gu);
  if (!parts?.length) invalid("Enter a keyword to search.");
  return [...new Set(parts)].slice(0, 12);
}

export function positive(input: Input, key: string) {
  const number = integer(input, key);
  if (!number) invalid(`${key} must be a positive integer.`);
  return number;
}

export const editable = [
  "summary",
  "details",
  "tags",
  "kind",
  "importance",
  "pinned",
];

export function content(input: Input, current?: Memory) {
  if (current && !editable.some((key) => input[key] !== undefined))
    invalid("Change at least one field.");
  const {
    name,
    summary,
    details,
    kind = "fact",
    tags = [],
    importance = 50,
    pinned = false,
  } = { ...current, ...input } as Input;
  const validKind = kinds.find((item) => item === kind);
  if (!validKind) invalid("Choose a memory kind.");
  if (!Array.isArray(tags) || tags.length > limits.tags)
    invalid("Use up to 20 tags.");
  if (
    typeof importance !== "number" ||
    !Number.isInteger(importance) ||
    importance < 0 ||
    importance > 100
  )
    invalid("Importance must be a whole number from 0 to 100.");
  if (typeof pinned !== "boolean") invalid("Pinned must be true or false.");
  return {
    name: slug(name, "name", limits.name),
    summary: field(summary, "summary", limits.summary).replace(/\s+/gu, " "),
    details: field(details, "details", limits.details),
    tags: [...new Set(tags.map((tag) => slug(tag, "tag", 40)))],
    kind: validKind,
    importance,
    pinned,
  };
}

export function reason(input: Input) {
  return field(input.reason, "reason", limits.reason);
}
