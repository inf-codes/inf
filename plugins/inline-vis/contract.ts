export type Format = "html" | "markdown";
export type DocumentSource = { format: Format; content: string };

export const maxBytes = 128 * 1024;
export const minHeight = 80;
export const maxHeight = 2000;

// Core uses UTF-8 byte limits. QuickJS has no browser TextEncoder.
function fits(value: string, limit: number) {
  if (value.length > limit) return false;
  let bytes = 0;
  for (const char of value) {
    const point = char.codePointAt(0) ?? 0;
    if (!point || (point >= 0xd800 && point <= 0xdfff)) return false;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes > limit) return false;
  }
  return true;
}

export function previewText(value: unknown): value is string {
  return typeof value === "string" && fits(value, maxBytes);
}

// One literal, portable workspace path. Core checks descriptor ownership,
// symlinks, hard links and protected names when it actually opens the file.
export function fileFormat(file: unknown): Format | undefined {
  if (
    typeof file !== "string" ||
    !fits(file, 1024) ||
    /[\\:"<>|?*#%\p{Cc}\p{Cf}]/u.test(file)
  )
    return;
  const parts = file.split("/");
  if (
    parts.length > 48 ||
    parts.some(
      (part) => !part || part.trim() !== part || /^[.-]|\.$/.test(part),
    )
  )
    return;
  if (/\.html?$/i.test(file)) return "html";
  if (/\.(md|markdown)$/i.test(file)) return "markdown";
}

type Request =
  | { kind: "inline"; html: string }
  | { kind: "workspace"; file: string; format: Format; height?: number }
  | { kind: "error"; message: string };

const invalid: Request = {
  kind: "error",
  message: 'Use ::inline-vis{file="report.html"} with an optional height.',
};

export function parsePreview(data: unknown): Request {
  if (!data || typeof data !== "object" || Object.keys(data).length !== 1)
    return invalid;
  if (Object.hasOwn(data, "html") && "html" in data) {
    if (!previewText(data.html))
      return { kind: "error", message: "Use UTF-8 text up to 128 KiB." };
    if (!data.html.trim())
      return { kind: "error", message: "The HTML is empty." };
    return { kind: "inline", html: data.html };
  }
  if (!("directive" in data) || !Object.hasOwn(data, "directive"))
    return invalid;
  const line = data.directive;
  if (typeof line !== "string" || line.length > 2048) return invalid;
  const body = /^::inline-vis\{[ \t]*([^\r\n{}]*)\}$/.exec(line)?.[1];
  if (!body) return invalid;
  const attrs = new Map<string, string>();
  const attribute = /(file|height|source)="([^"]*)"(?:[ \t]+|$)/y;
  while (attribute.lastIndex < body.length) {
    const match = attribute.exec(body);
    if (!match || attrs.has(match[1])) return invalid;
    attrs.set(match[1], match[2]);
  }
  if (attrs.has("source") && attrs.get("source") !== "workspace")
    return { kind: "error", message: "Only workspace files can be previewed." };
  const file = attrs.get("file");
  const format = fileFormat(file);
  if (!file || !format)
    return {
      kind: "error",
      message: "Use a workspace-relative .html, .htm, .md or .markdown file.",
    };
  const size = attrs.get("height");
  if (size === undefined) return { kind: "workspace", file, format };
  const height = Number(size);
  if (!/^\d{2,4}$/.test(size) || height < minHeight || height > maxHeight)
    return {
      kind: "error",
      message: "Use a whole height from 80 to 2000 pixels.",
    };
  return { kind: "workspace", file, format, height };
}
