import { type Turn, useCore } from "@inf.codes/ui-runtime";
import { useState } from "react";

// One bounded set of explicit choices per client. No activity output, source
// paths or draft contents are retained when a row leaves the window.
const choices = new WeakMap<object, Map<string, boolean>>();
export function useDisclosure(
  turn: Turn,
  control: string,
  ids: string[],
  defaultOpen = false,
  standaloneGroup?: string,
) {
  const { query, state } = useCore();
  const [, redraw] = useState(0);
  const keyOf = (id: string, group: string) =>
    JSON.stringify([
      state?.identity.networkId,
      state?.identity.nodeId,
      turn.chatId,
      turn.id,
      group,
      id,
    ]);
  const keys = ids.map((id) => keyOf(id, control));
  const saved = choices.get(query);
  const open =
    keys.map((key) => saved?.get(key)).find((v) => v !== undefined) ??
    defaultOpen;
  function onOpenChange(next: boolean) {
    const store = choices.get(query) ?? new Map<string, boolean>();
    const write =
      standaloneGroup && ids.length === 1
        ? [...keys, keyOf(ids[0], standaloneGroup)]
        : keys;
    for (const key of write) {
      if (key.length > 2048) continue;
      store.delete(key);
      store.set(key, next);
    }
    while (store.size > 1024) {
      const oldest = store.keys().next().value;
      if (oldest === undefined) break;
      store.delete(oldest);
    }
    choices.set(query, store);
    redraw((value) => value + 1);
  }
  return { open, onOpenChange };
}

export function revealAgent(
  { query, state }: ReturnType<typeof useCore>,
  turn: Turn,
  agentId: string,
) {
  const store = choices.get(query) ?? new Map<string, boolean>();
  const write = (control: string, id: string) => {
    const key = JSON.stringify([
      state?.identity.networkId,
      state?.identity.nodeId,
      turn.chatId,
      turn.id,
      control,
      id,
    ]);
    store.delete(key);
    store.set(key, true);
  };
  for (const agent of turn.subagents ?? []) write("agents", agent.id);
  write("agent", agentId);
  while (store.size > 1024) {
    const first = store.keys().next().value;
    if (first === undefined) break;
    store.delete(first);
  }
  choices.set(query, store);
}
