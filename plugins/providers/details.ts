import { type Dispatch, isObject, type Json } from "@inf.codes/plugin-sdk";
import type { TurnDetails } from "@inf.codes/plugin-sdk/chat";
import { active, readTurnValue } from "./model";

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
