import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { maxLength } from "./tex";

export interface Formula {
  start: number;
  end: number;
  body: string;
  display: boolean;
}

const maxParts = 96;
const maxTotal = 16_384;
const command = /\\[a-zA-Z]+/;
const url = /(?:(?:https?|file|ftp):\/\/|www\.|mailto:)[^\s<]+/iy;
const environment =
  /^\\begin\{(aligned(?:at)?|gathered|(?:align|alignat|gather|equation)\*?|d?r?cases|d?array|(?:small|[pbBvV])?matrix\*?|split)\}/;
const atom =
  /^(?:[a-zA-Zα-ωΑ-Ω]\d*(?:[_^](?:[a-zA-Z0-9]+|\{[^{}]+\}))*|\\[a-zA-Z]+)$/;

// Bare notation is deliberately narrower than explicit TeX. Reject identifiers,
// prose, dates, paths and ratios such as (user_id), (optional) and (1/2).
function prose(body: string) {
  const expression = body
    .replace(
      /\\(?:text(?:tt|rm|sf|bf|it)?|operatorname|begin|end)\{[^{}]*\}/g,
      "",
    )
    .replace(/[_^]\{[a-zA-Z0-9]+\}/g, "")
    .replace(/\\[a-zA-Z]+/g, "");
  return /[a-zA-Z]{3,}|[^\p{ASCII}\p{Script=Greek}\p{Sm}ℝℂℕℤℚℙ·]/u.test(
    expression,
  );
}

function parentheses(body: string) {
  if (!body || prose(body) || /^[a-zA-Z]\d+$/.test(body)) return false;
  if (
    body.startsWith("(") &&
    balanced(body, 0, body.length, false) === body.length - 1
  )
    return parentheses(body.slice(1, -1).trim());
  if (atom.test(body) || command.test(body)) return true;
  if (
    body.includes(",") &&
    body.split(",").every((part) => atom.test(part.trim()))
  )
    return true;
  if (/^1\s*\/\s*[a-zA-Zα-ωΑ-Ω](?:\d+|_[a-zA-Z0-9]+)?$/.test(body)) return true;
  return (
    /[a-zA-Zα-ωΑ-Ω]/.test(body) &&
    (/[<>≤≥≠=^]/.test(body) || (body.includes("_") && /[+*/-]/.test(body)))
  );
}

function dollars(body: string) {
  if (!body || body !== body.trim() || /[\r\n]/.test(body)) return false;
  if (
    /^[A-Z][A-Z0-9_]{2,}$/.test(body) ||
    /^[+-]?[\d.,]+(?:[kKmM]|USD|USDT)?$/.test(body)
  )
    return false;
  if (command.test(body) || /^[a-zA-Z]{1,6}\([^()]+\)$/.test(body)) return true;
  if (prose(body)) return false;
  return (
    /^[a-zA-Zα-ωΑ-Ω]{1,2}$/.test(body) ||
    atom.test(body) ||
    /[\p{Sm}^*/ℝℂℕℤℚℙ·-]/u.test(body) ||
    parentheses(body)
  );
}

function bare(body: string) {
  if (
    !command.test(body) ||
    /[$\x60]|^(?:\\[[(]|>|#{1,6}\s|[+*-]\s|\d+\.\s)/.test(body) ||
    prose(body)
  )
    return false;
  const env = environment.exec(body);
  if (env) return body.endsWith(`\\end{${env[1]}}`);
  return /[=^]|\\(?:sim|propto|approx|qquad|displaystyle|frac|sqrt|sum|int)\b/.test(
    body,
  );
}

interface Range {
  start: number;
  end: number;
}

// Use the same CommonMark parser as replies for actual code and link ranges,
// including nested lists, reference links and fences still open while streaming.
// Ordinary equations do not pay for a second Markdown pass.
function protectedRanges(text: string) {
  const ranges: Range[] = [];
  if (/\x60|<[^<>]+>|~{3}|\]\s*[(:]| {4}|\t/.test(text)) {
    function visit(node: Nodes) {
      if (
        /^(?:code|inlineCode|html|link|linkReference|image|imageReference|definition)$/.test(
          node.type,
        )
      ) {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start !== undefined && end !== undefined)
          ranges.push({ start, end });
      } else if ("children" in node) {
        for (const child of node.children) visit(child);
      }
    }
    visit(fromMarkdown(text));
  }
  for (const match of text.matchAll(
    /^ {0,3}::[\w-]+\{[^\n]*\}|^(?:diff --git |@@ -|--- a\/)[\s\S]*|^-\S[^\n]*\n\+\S[^\n]*/gim,
  )) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges.sort((a, b) => a.start - b.start);
}

interface Search {
  remaining: number;
}

function closing(
  text: string,
  from: number,
  close: string,
  limit: number,
  search: Search,
) {
  for (let i = from; i < limit; i++) {
    if (--search.remaining < 0) break;
    if (text.startsWith(close, i) && i + close.length <= limit) return i;
    if (text[i] === "\\") i++;
    else if (close === "$" && /[\r\n]/.test(text[i])) break;
  }
  return -1;
}

function balanced(
  text: string,
  start: number,
  end: number,
  display: boolean,
  search?: Search,
) {
  const open = display ? "[" : "(";
  const close = display ? "]" : ")";
  let depth = 1;
  for (let i = start + 1; i < end; i++) {
    if (search && --search.remaining < 0) break;
    const ch = text[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (!display && /[\r\n]/.test(ch)) break;
    if (ch !== open && ch !== close) continue;
    // TeX fence pairs need not use the same shape, e.g. \left. ... \right].
    if (
      /\\(?:left|right|[bB]igg?[lr]?)\s*$/.test(
        text.slice(Math.max(start, i - 12), i),
      )
    )
      continue;
    depth += ch === open ? 1 : -1;
    if (depth === 0) return i;
    if (depth > 32) break;
  }
  return -1;
}

function standalone(text: string, start: number, end: number) {
  for (let i = start - 1; i >= 0 && text[i] !== "\n"; i--)
    if (text[i] !== " " && text[i] !== "\t") return false;
  return /^[ \t.,;:!?。，、]*(?:\r?\n|$)/.test(text.slice(end));
}

function scan(text: string, excluded: Range[]) {
  const parts: Formula[] = [];
  // Overlapping unclosed delimiters must not each scan a full expression.
  const search = { remaining: maxLength + 4 * text.length };
  let region = 0;
  let budget = maxTotal;
  let paragraph = true;
  let i = 0;
  while (
    i < text.length &&
    parts.length < maxParts &&
    budget > 0 &&
    search.remaining > 0
  ) {
    while (excluded[region]?.end <= i) region++;
    const next = excluded[region];
    if (next && i >= next.start) {
      i = next.end;
      paragraph = false;
      continue;
    }
    const ch = text[i];
    if (/[fhwm]/i.test(ch)) {
      url.lastIndex = i;
      const link = url.exec(text);
      if (link) {
        const angleEnd = text[i - 1] === "<" ? link[0].indexOf(">") : -1;
        i = angleEnd >= 0 ? i + angleEnd + 1 : url.lastIndex;
        paragraph = false;
        continue;
      }
    }
    if (/\s/.test(ch)) {
      if (ch === "\n" && /^[ \t]*\r?\n/.test(text.slice(i + 1)))
        paragraph = true;
      i++;
      continue;
    }
    const boundary = next?.start ?? text.length;
    const limit = Math.min(boundary, i + maxLength + 4);
    let body = "";
    let display = false;
    let end = i;
    if (paragraph && ch !== "$" && ch !== "[") {
      const segment = text
        .slice(i, limit)
        .split(/\r?\n[ \t]*\r?\n/, 1)[0]
        .trimEnd();
      if (
        bare(segment) &&
        (i + segment.length === text.length ||
          /^[ \t]*(?:\r?\n[ \t]*\r?\n|$)/.test(text.slice(i + segment.length)))
      ) {
        display = true;
        body = segment;
        end += segment.length;
      }
    }
    paragraph = false;
    if (!body && (ch === "$" || (ch === "\\" && /[[(]/.test(text[i + 1])))) {
      const open =
        ch === "$" && text[i + 1] !== "$" ? "$" : text.slice(i, i + 2);
      const close = open === "\\[" ? "\\]" : open === "\\(" ? "\\)" : open;
      const from = i + open.length;
      const at = closing(text, from, close, limit, search);
      if (at === -1) {
        // Leave incomplete delimited input intact, including Markdown escapes.
        const pending = text.slice(i, limit);
        const raw = (
          open === "$" ? pending.split(/[\r\n]/, 1)[0] : pending
        ).trimEnd();
        if (
          limit === boundary &&
          (open !== "$" ||
            /^\$(?:\\[a-zA-Z]|[a-zA-Zα-ωΑ-Ω]\s*[_^=+*/<>-])/.test(raw))
        ) {
          parts.push({
            start: i,
            end: i + raw.length,
            body: "",
            display: false,
          });
          i += raw.length;
          budget -= raw.length;
          continue;
        }
        i += open.length;
        continue;
      }
      body = text.slice(from, at);
      if (
        body.includes("\n") &&
        /(?:^|\n) {0,3}>[ \t]?$/.test(text.slice(Math.max(0, i - 12), i))
      )
        body = body.replace(/(\r?\n) {0,3}>[ \t]?/g, "$1");
      end = at + close.length;
      if (open === "$" && (!dollars(body) || /[\w@$]/.test(text[end] ?? ""))) {
        i++;
        continue;
      }
      display =
        open === "\\[" ||
        (open === "$$" && (/[\r\n]/.test(body) || standalone(text, i, end)));
    } else if (
      !body &&
      (ch === "[" || ch === "(") &&
      !/[\p{L}\d_$\\}\]]/u.test(text[i - 1] ?? "") &&
      !/\b(?:if|for|while|switch|catch|return|function)\s*$/.test(
        text.slice(Math.max(0, i - 16), i),
      )
    ) {
      display = ch === "[";
      const at = balanced(text, i, limit, display, search);
      if (at !== -1) {
        const value = text.slice(i + 1, at).trim();
        if (
          display
            ? !prose(value) &&
              (command.test(value) || /[=^]/.test(value)) &&
              standalone(text, i, at + 1)
            : parentheses(value)
        ) {
          body = value;
          end = at + 1;
        }
      }
    }
    if (end > i) {
      body = body.trim();
      if (body.length > maxLength || body.length > budget) break;
      parts.push({ start: i, end, body, display });
      budget -= body.length || end - i;
      i = end;
    } else {
      i += ch === "\\" ? 2 : 1;
    }
  }
  return parts;
}

const maxMessage = 262_144;
function parse(text: string): { parts: Formula[]; excluded?: Range[] } {
  if (text.length > maxMessage || !/[$\\[(]/.test(text)) return { parts: [] };
  const candidates = scan(text, []);
  if (!candidates.length) return { parts: candidates };
  const excluded = protectedRanges(text);
  return {
    parts: excluded.length ? scan(text, excluded) : candidates,
    excluded,
  };
}

export function formulas(text: string) {
  return parse(text).parts;
}

// Each mounted live reply owns its own checkpoint. Keep one full expression's
// lookahead and never split an expression, code block or link. A late link
// definition can reinterpret earlier text. Edits and trims start over.
export function streamingFormulas() {
  let previous = "";
  let offset = 0;
  let saved: Formula[] = [];
  return (text: string) => {
    if (text.length > maxMessage) return [];
    if (!text.startsWith(previous)) {
      offset = 0;
      saved = [];
    }
    previous = text;
    const tail = text.slice(offset);
    if (/^[ \t]*\[[^\n]*\]:/m.test(tail)) return formulas(text);
    if (saved.length === maxParts) return saved;
    const { parts: appended, excluded } = parse(tail);
    const parts = saved.slice();
    let remaining = maxTotal;
    for (const part of saved)
      remaining -= part.body.length || part.end - part.start;
    for (const part of appended) {
      remaining -= part.body.length || part.end - part.start;
      if (remaining < 0 || parts.length >= maxParts) break;
      parts.push({
        ...part,
        start: part.start + offset,
        end: part.end + offset,
      });
    }

    const split = tail.lastIndexOf("\n\n", tail.length - maxLength - 6);
    if (split <= 0) return parts;
    const cut = split + 2;
    const crosses = ({ start, end }: Range) => start < cut && end > cut;
    const section = tail.slice(0, cut);
    // Without a candidate the Markdown pass was skipped, so a fence or
    // patch may still be open. Keep HTML and list continuations together.
    if (
      !appended.some(crosses) &&
      !excluded?.some(crosses) &&
      !/(?:<[a-z!/]|^(?: {4}|\t))/im.test(section) &&
      (excluded || !/\x60{3}|~{3}|^(?:diff --git |@@ -|--- a\/)/m.test(section))
    ) {
      offset += cut;
      saved = parts.filter((part) => part.end <= offset);
    }
    return parts;
  };
}
