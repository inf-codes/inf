import type { ReadingPosition } from "@inf.codes/ui/hooks/use-virtual-rows";
import { type Turn, useCore } from "@inf.codes/ui-runtime";
import { createContext, useState } from "react";

export type Reply = Pick<Turn, "id" | "chatId">;
type Core = ReturnType<typeof useCore>;
type Reading = { first: number; position: ReadingPosition };
type Memory = {
  choices: Map<string, boolean>;
  bookmarks: Map<string, Reading>;
};

// A different node can replace the whole view bundle. Keep its small UI
// preferences for the lifetime of this client, including when returning to
// a signed view. Never save chat text, tool output or drafts to storage.
const slot = Symbol.for("inf.chat-view.memory.v1");
const host = globalThis as typeof globalThis & {
  [slot]?: WeakMap<object, Memory>;
};
host[slot] ??= new WeakMap<object, Memory>();
const clients = host[slot];

export function chatMemory(query: Core["query"]) {
  let memory = clients.get(query);
  if (!memory) {
    memory = { choices: new Map(), bookmarks: new Map() };
    clients.set(query, memory);
  }
  return memory;
}

export const ReplyTurn = createContext<Reply | undefined>(undefined);

export function remember<T>(
  map: Map<string, T>,
  key: string,
  value: T,
  limit: number,
) {
  if (key.length > 2048) return;
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function keysFor({ state }: Core, turn: Reply) {
  const identity = state?.identity;
  return (control: string, id: string) =>
    JSON.stringify([
      identity?.networkId,
      identity?.nodeId,
      turn.chatId,
      turn.id,
      control,
      id,
    ]);
}

export function useDisclosure(
  turn: Reply,
  control: string,
  ids: string[],
  defaultOpen = false,
  standaloneGroup?: string,
) {
  const core = useCore();
  const saved = chatMemory(core.query).choices;
  const keyOf = keysFor(core, turn);
  const keys = ids.map((id) => keyOf(control, id));
  // A visible row should keep its choice even if the bounded cache evicts it.
  const [local, setLocal] = useState<{ key: string; open: boolean }>();
  const open =
    keys.map((key) => saved.get(key)).find((v) => v !== undefined) ??
    (local && keys.includes(local.key) ? local.open : defaultOpen);
  function onOpenChange(next: boolean) {
    // A standalone command may become a run after another delta. The child
    // and parent hold independent choices once the group exists.
    if (standaloneGroup && ids.length === 1)
      remember(saved, keyOf(standaloneGroup, ids[0]), next, 1024);
    for (const key of keys) remember(saved, key, next, 1024);
    setLocal({ key: keys[0], open: next });
  }
  return { open, onOpenChange };
}

export function revealAgent(core: Core, turn: Turn, agentId: string) {
  const saved = chatMemory(core.query).choices;
  const keyOf = keysFor(core, turn);
  for (const agent of turn.subagents ?? [])
    remember(saved, keyOf("agents", agent.id), true, 1024);
  remember(saved, keyOf("agent", agentId), true, 1024);
}
