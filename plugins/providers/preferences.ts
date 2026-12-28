import { useSyncExternalStore } from "react";
import { type Choice, readChoice } from "./model";

const cache = new Map<string, Choice | null>();
const listeners = new Set<() => void>();

function key(nodeId: string, group?: string) {
  return `inf.codes.providers.${group ? `${group}.` : ""}${nodeId}.default`;
}

function preference(id: string) {
  if (!cache.has(id)) {
    try {
      cache.set(id, readChoice(JSON.parse(localStorage.getItem(id) ?? "null")));
    } catch {
      cache.set(id, null);
    }
  }
  return cache.get(id) ?? null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDefault(nodeId: string, group?: string) {
  const id = key(nodeId, group);
  return useSyncExternalStore(
    subscribe,
    () => preference(id),
    () => null,
  );
}

export function setDefault(
  nodeId: string,
  choice: Choice | null,
  group?: string,
) {
  const id = key(nodeId, group);
  cache.set(id, choice);
  try {
    localStorage.setItem(id, JSON.stringify(choice));
  } catch {
    // Keep an explicit choice in memory in storage-restricted webviews.
  }
  for (const listener of listeners) listener();
}
