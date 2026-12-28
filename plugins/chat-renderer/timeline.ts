import type { TurnPosition } from "@inf.codes/plugin-sdk/chat";

type Positioned = { position?: TurnPosition };
export type ReplyText = {
  kind: "text";
  key: string;
  start: number;
  body: string;
};

// Interleave only visible, already merged calls. A late output delta must
// neither split Markdown nor move the command to the end of the response.
export function interleave<T extends Positioned>(
  blocks: T[],
  answer: string,
  start = 0,
) {
  const rows: (T | ReplyText)[] = [];
  let cursor = 0;
  const append = (end: number) => {
    if (end <= cursor) return;
    const body = answer.slice(cursor, end);
    if (body.trim())
      rows.push({
        kind: "text",
        key: `text-${start + cursor}`,
        start: start + cursor,
        body,
      });
    cursor = end;
  };
  // Old transcripts have no positions. Stable sorting keeps their existing
  // activity order before the single, intact reply.
  for (const block of [...blocks].sort(
    (a, b) =>
      (a.position?.offset ?? 0) - (b.position?.offset ?? 0) ||
      (a.position?.order ?? 0) - (b.position?.order ?? 0),
  )) {
    if (block.position) {
      // The final journal may already include calls beyond the last
      // streamed character while the saved message is still in flight.
      const end = Math.min(block.position.offset - start, answer.length);
      // Never split a surrogate pair on a malformed remote boundary.
      if (end > cursor && !/[\uDC00-\uDFFF]/.test(answer.charAt(end)))
        append(end);
    }
    rows.push(block);
  }
  append(answer.length);
  return rows;
}
