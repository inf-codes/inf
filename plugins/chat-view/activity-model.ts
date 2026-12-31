import type { ToolResultStatus } from "@inf.codes/ui/agents/tool-result";
import type { Activity, Turn } from "@inf.codes/ui-runtime";

export function live(turn: Turn) {
  return turn.status === "running" || turn.status === "waiting_for_input";
}
export function phase(
  status: string | undefined,
  turn: Turn,
  exitCode?: number,
): ToolResultStatus {
  switch (status?.toLowerCase()) {
    case "running":
    case "inprogress":
    case "in_progress":
    case "pending":
    case "queued":
    case "active":
    case "started":
      return live(turn)
        ? "running"
        : turn.status === "completed"
          ? "success"
          : turn.status === "failed"
            ? "error"
            : "cancelled";
    case "failed":
    case "error":
    case "errored":
      return "error";
    case "stopped":
    case "canceled":
    case "cancelled":
    case "interrupted":
    case "declined":
    case "denied":
      return "cancelled";
    default:
      return exitCode ? "error" : "success";
  }
}
export function elapsed(ms: number) {
  const s = Math.floor(Math.max(ms, 0) / 1000);
  const m = Math.floor(s / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    (m >= 60 ? Math.floor(m / 60) + ":" + pad(m % 60) : String(m)) +
    ":" +
    pad(s % 60)
  );
}
type Segment =
  | { kind: "text"; key: string; offset: number; text: string }
  | { kind: "command" | "trace"; key: string; items: Activity[] }
  | { kind: "item"; key: string; item: Activity };

// Offsets are measured in the provider's original UTF-16 reply. A final
// result can arrive before the text cursor, and a snapshot can repeat an
// invocation with a longer body. Keep each invocation's original location.
export function mergeInvocations(activities: Activity[]) {
  const unique = new Map<string, Activity>();
  for (const activity of activities) {
    const key = JSON.stringify([activity.agentId, activity.id]);
    const first = unique.get(key);
    const onlyStatus =
      first &&
      first.kind.toLowerCase() !== "tool" &&
      activity.kind.toLowerCase() === "tool";
    unique.set(
      key,
      first
        ? {
            ...first,
            ...(onlyStatus
              ? { status: activity.status ?? first.status }
              : activity),
            offset: first.offset ?? activity.offset,
            order: first.order ?? activity.order,
            startedAt: first.startedAt ?? activity.startedAt,
          }
        : activity,
    );
  }
  return [...unique.values()].sort(
    (a, b) =>
      (a.offset ?? 0) - (b.offset ?? 0) || (a.order ?? 0) - (b.order ?? 0),
  );
}
export function interleave(answer: string, activities: Activity[]) {
  const entries = mergeInvocations(activities);
  const segments: Segment[] = [];
  let cursor = 0;
  function append(end: number) {
    if (end <= cursor) return;
    const text = answer.slice(cursor, end);
    if (text.trim())
      segments.push({
        kind: "text",
        key: "text-" + cursor,
        offset: cursor,
        text,
      });
    cursor = end;
  }
  for (const item of entries) {
    let offset = Math.max(0, Math.min(item.offset ?? 0, answer.length));
    if (offset > 0 && /[\uDC00-\uDFFF]/.test(answer.charAt(offset))) offset--;
    append(offset);
    const kind = item.kind.toLowerCase();
    const group =
      kind === "command"
        ? "command"
        : kind === "tool" && !item.detail
          ? "trace"
          : null;
    const last = segments.at(-1);
    if (group) {
      if (last?.kind === group) last.items.push(item);
      else
        segments.push({
          kind: group,
          key: group + "-" + item.id,
          items: [item],
        });
    } else segments.push({ kind: "item", key: "activity-" + item.id, item });
  }
  append(answer.length);
  return segments;
}
