import { type Dispatch, isObject, type Json } from "@inf.codes/plugin-sdk";
import {
  type ChatService,
  type SubagentEntry,
  subagentStates,
  type TurnDetails,
} from "@inf.codes/plugin-sdk/chat";
import { active, readSubagentStep, readTurnValue } from "./model";

function sourceBlocks(raw: Json | undefined, kind: string) {
  if (!Array.isArray(raw)) return;
  const blocks: NonNullable<SubagentEntry["blocks"]> = [];
  let remaining = 8192;
  const encoder = new TextEncoder();
  for (const block of raw.slice(0, 16)) {
    if (
      !isObject(block) ||
      !(
        (kind === "edit" && block.kind === "diff") ||
        (kind === "tool" && block.kind === "code")
      ) ||
      typeof block.text !== "string" ||
      !block.text ||
      block.text.length > remaining
    )
      continue;
    const bytes = encoder.encode(block.text).length;
    if (bytes > remaining) continue;
    remaining -= bytes;
    const { path, language } = block;
    blocks.push({
      kind: block.kind,
      text: block.text,
      ...(typeof path === "string" &&
        path.length <= 256 &&
        !/^\.{1,2}$|[\\/:?#%\p{Cc}]/u.test(path) && { path }),
      ...(typeof language === "string" &&
        /^[\w+#.-]{1,32}$/.test(language) && { language }),
    });
  }
  if (blocks.length) return blocks;
}

export const fetchSubagentLog: NonNullable<ChatService["subagentLog"]> = async (
  dispatch,
  nodeId,
  id,
  turnId,
  agentId,
  live,
) => {
  // Live turns must never enter the archive cache or expose interactive controls.
  const turn = live
    ? await dispatch(nodeId, {
        plugin: "providers",
        action: "details",
        payload: { id, turnId },
      }).then((raw) => {
        const data = readTurnValue(raw);
        return (
          data && {
            ...data,
            truncated: isObject(raw) && raw.truncated === true,
          }
        );
      })
    : await fetchDetails(dispatch, nodeId, id, turnId);
  if (turn?.id !== turnId) return;
  const agent = turn.subagents?.find((item) => item.id === agentId);
  if (!agent) return;
  const entries: SubagentEntry[] = [];
  const calls = new Map<number, SubagentEntry>();
  let state: SubagentEntry["status"] | undefined;
  for (const row of turn.activities ?? []) {
    if (!isObject(row) || row.kind !== "subagent" || row.id !== agentId)
      continue;
    const at =
      typeof row.at === "number" &&
      Number.isSafeInteger(row.at) &&
      row.at > 0 &&
      row.at <= 8.64e15
        ? row.at
        : undefined;
    if (row.step === undefined) {
      const status = subagentStates.find((s) => s === row.status);
      if (status && status !== state) {
        entries.push({ at, status });
        state = status;
      }
      continue;
    }
    const step = readSubagentStep(row.step);
    if (!step) continue;
    // Completion updates the original row in place, keeping invocation time
    // and order even if concurrent tools finish in the opposite order.
    let entry = calls.get(step.id);
    if (!entry) {
      entry = { at, step, status: step.status };
      calls.set(step.id, entry);
      entries.push(entry);
    } else {
      if (entry.step?.kind !== step.kind) continue;
      entry.step = step;
      entry.status = step.status;
    }
    const blocks = sourceBlocks(row.blocks, step.kind);
    if (blocks) entry.blocks = blocks;
  }
  return { agent, entries, truncated: turn.truncated };
};

export function parseDetails(
  value: Json,
  turnId: string,
): TurnDetails | undefined {
  const turn = readTurnValue(value);
  // A stale archive must never turn a historical message into a live approval.
  if (!isObject(value) || !turn || turn.id !== turnId || active(turn)) return;
  const steers = Array.isArray(value.events)
    ? value.events.flatMap((event) =>
        isObject(event) &&
        event.type === "steer" &&
        typeof event.text === "string"
          ? [event.text]
          : [],
      )
    : [];
  return { ...turn, steers, truncated: value.truncated === true };
}

type Result = Promise<TurnDetails | undefined>;
interface Cache {
  entries: Map<string, Result>;
  running: number;
  queue: Array<() => void>;
}

// One fetch per settled turn, even when both the widget and the timeline need
// it. Cache only the projection, scoped to the current connection and computer.
const connections = new WeakMap<Dispatch, Cache>();
export function fetchDetails(
  dispatch: Dispatch,
  nodeId: string,
  id: string,
  turnId: string,
): Result {
  const cache: Cache = connections.get(dispatch) ?? {
    entries: new Map(),
    running: 0,
    queue: [],
  };
  connections.set(dispatch, cache);
  const key = JSON.stringify([nodeId, id, turnId]);
  const found = cache.entries.get(key);
  if (found) return found;
  const operation = new Promise<void>((resolve) => {
    if (cache.running < 3) {
      cache.running++;
      resolve();
    } else cache.queue.push(resolve);
  }).then(async () => {
    try {
      const response = await dispatch(nodeId, {
        plugin: "providers",
        action: "details",
        payload: { id, turnId },
      });
      const details = parseDetails(response, turnId);
      if (!details) cache.entries.delete(key);
      return details;
    } catch {
      cache.entries.delete(key);
      return undefined;
    } finally {
      const next = cache.queue.shift();
      if (next) next();
      else cache.running--;
    }
  });
  if (cache.entries.size >= 24) {
    const oldest = cache.entries.keys().next();
    if (!oldest.done) cache.entries.delete(oldest.value);
  }
  cache.entries.set(key, operation);
  return operation;
}
