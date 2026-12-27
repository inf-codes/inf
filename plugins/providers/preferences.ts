import { useSyncExternalStore } from "react";
import { type Choice, readChoice } from "./model";

const cache = new Map<string, Choice | null>();
const listeners = new Set<() => void>();

function key(nodeId: string) {
  return `inf.codes.providers.${nodeId}.default`;
}

function preference(nodeId: string) {
  if (!cache.has(nodeId)) {
    try {
      cache.set(
        nodeId,
        readChoice(JSON.parse(localStorage.getItem(key(nodeId)) ?? "null")),
      );
    } catch {
      cache.set(nodeId, null);
    }
  }
  return cache.get(nodeId) ?? null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDefault(nodeId: string) {
  return useSyncExternalStore(
    subscribe,
    () => preference(nodeId),
    () => null,
  );
}

export function setDefault(nodeId: string, choice: Choice | null) {
  cache.set(nodeId, choice);
  try {
    localStorage.setItem(key(nodeId), JSON.stringify(choice));
  } catch {
    // Keep an explicit choice in memory in storage-restricted webviews.
  }
  for (const listener of listeners) listener();
}
