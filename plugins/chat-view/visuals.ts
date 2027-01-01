import type { Turn } from "@inf.codes/ui-runtime";
import { fromMarkdown } from "mdast-util-from-markdown";

type Visual = {
  start: number;
  end: number;
  data:
    | { html: string }
    | { directive: string }
    | { writing: true }
    | { external: string };
};

export type ReplyVisuals = {
  chatId: string;
  turnId: string;
  archived?: boolean;
  blocks: Visual[];
};

// Parse the full answer before interleaving activities. A tool offset in a
// quoted example must never promote part of the example to a file read.
export function visualBlocks(text: string, status: Turn["status"]) {
  const blocks: Visual[] = [];
  if (
    (!text.includes("inline-vis") && !text.includes("visualize")) ||
    text.length > 100_000 ||
    /(?:^|\n)(?:[>*_#~-][ \t]*){500,}/.test(text)
  )
    return blocks;
  const streaming = status === "running" || status === "waiting_for_input";
  if (!streaming && status !== "completed") return blocks;
  const last = text.trimEnd().length;
  for (const node of fromMarkdown(text).children) {
    if (blocks.length >= 8) break;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    if (node.type === "code" && node.lang === "inline-vis" && !node.meta) {
      const raw = text.slice(start, end);
      const open = /^(`{3,}|~{3,})[ \t]*inline-vis[ \t]*(?:\r?\n|$)/.exec(
        raw,
      )?.[1];
      if (!open) continue;
      const close = /\n {0,3}(`{3,}|~{3,})[ \t]*$/.exec(raw)?.[1];
      if (close?.startsWith(open) && node.value.trim()) {
        blocks.push({ start, end, data: { html: node.value } });
      } else if (streaming && !close?.startsWith(open)) {
        blocks.push({ start, end, data: { writing: true } });
      }
    }
    // Only top-level plain text lines in a completed assistant reply.
    // Ignore links, inline code, HTML, quotes, lists and escaped examples.
    if (node.type !== "paragraph" || streaming) continue;
    for (const child of node.children) {
      if (child.type !== "text") continue;
      const from = child.position?.start.offset;
      const to = child.position?.end.offset;
      if (from === undefined || to === undefined) continue;
      const lines =
        /^ {0,3}(::inline-vis\{[^\r\n]*\}|visualize[ \t]+\{[^\r\n]*\})[ \t]*$/gm;
      for (const line of text.slice(from, to).matchAll(lines)) {
        const at = from + line.index;
        const after = at + line[0].length;
        // CommonMark can leave indentation outside the text node.
        const left = text.lastIndexOf("\n", Math.max(0, at - 1)) + 1;
        if (
          at - left > 3 ||
          !/^ *$/.test(text.slice(left, at)) ||
          (after < text.length && !/[\r\n]/.test(text[after]))
        )
          continue;
        const source = line[1];
        if (source.startsWith("visualize")) {
          // Other clients emit a final file reference. Keep it inert, even
          // when its path happens to be inside the current workspace.
          if (
            after < last ||
            source.length > 2048 ||
            !/^visualize\s+\{\s*"path"\s*:\s*"[^"]+\.html?"\s*\}$/.test(source)
          )
            continue;
          blocks.push({ start: at, end: after, data: { external: source } });
        } else {
          blocks.push({ start: at, end: after, data: { directive: source } });
        }
        if (blocks.length >= 8) return blocks;
      }
    }
  }
  return blocks;
}

export function segmentBlocks(
  blocks: Visual[],
  offset: number,
  length: number,
) {
  return blocks.filter(
    (block) => block.start >= offset && block.end <= offset + length,
  );
}
