import {
  type AppState,
  type Dispatch,
  isObject,
  type Json,
  type PluginContext,
} from "@inf.codes/plugin-sdk";
import type { Position } from "./protocol";

const slug = /^[a-z][a-z0-9-]{0,63}$/;

export async function fetchApp(
  dispatch: Dispatch,
  id: string,
  digest: string,
  sources: readonly string[],
) {
  for (const target of sources) {
    try {
      const code = await dispatch(target, {
        plugin: "plugins",
        action: "bundle",
        payload: { id, digest },
      });
      if (typeof code === "string" && code.length > 0) return code;
    } catch {
      // A read of the same immutable bundle can safely use another replica.
    }
  }
  throw Error("unavailable");
}

export function publicNodes({ nodes }: AppState) {
  return Object.entries(nodes).map(([id, { online, snapshot }]) => ({
    id,
    online,
    revision: snapshot?.revision ?? null,
  }));
}

// The frame never chooses its own identity, permissions, or storage key.
export async function handleRequest(
  { state, dispatch }: PluginContext,
  caller: string,
  digest: string,
  message: Record<string, Json>,
  save: (settings: Record<string, Json>) => void,
): Promise<Json> {
  const entry = state.catalog.get(caller);
  if (!entry || entry.digest !== digest || entry.status !== "enabled")
    throw Error("unavailable");
  if (message.type === "save" && isObject(message.settings)) {
    if (
      new TextEncoder().encode(JSON.stringify(message.settings)).length > 16384
    )
      throw Error("too_large");
    save(message.settings);
    return null;
  }
  const { plugin, method, target = entry.sources[0], payload = null } = message;
  if (
    message.type !== "call" ||
    typeof plugin !== "string" ||
    !slug.test(plugin) ||
    typeof method !== "string" ||
    !slug.test(method) ||
    plugin === "plugins" ||
    plugin === "ask-user-question" ||
    plugin === "automations" ||
    plugin === "inf-control" ||
    plugin === "worktrees" ||
    plugin === "chat-title-generation" ||
    plugin === "composer-predictions" ||
    plugin === "computer-use" ||
    plugin === "concurrency-limit" ||
    plugin === "settings" ||
    plugin === "voice" ||
    plugin === "secrets" ||
    plugin === "devices" ||
    plugin === "inline-vis" ||
    plugin === "projects" ||
    plugin === "memory" ||
    plugin === "storage" ||
    plugin === "browser" ||
    plugin === "terminal" ||
    (plugin === "push-notifications" && method !== "send") ||
    (plugin === "chats" &&
      !["list", "create", "rename", "messages", "send"].includes(method)) ||
    (plugin === "providers" && method !== "list") ||
    (plugin === "node" && method === "view")
  )
    throw Error("forbidden");
  const { methods, calls } = entry.manifest;
  if (
    !(plugin === caller
      ? methods.includes(method)
      : calls.includes(`${plugin}.${method}`))
  )
    throw Error("forbidden");
  if (
    typeof target !== "string" ||
    !entry.sources.includes(target) ||
    !state.nodes[target]?.online
  )
    throw Error("offline");
  return dispatch(target, { plugin, action: method, payload });
}

export function positions(data: Json): Position[] {
  if (!Array.isArray(data)) return [];
  const slots = new Map<string, Position>();
  for (const item of data.slice(0, 12)) {
    if (!isObject(item)) continue;
    const { name, top, left, width } = item;
    if (
      typeof name !== "string" ||
      !slug.test(name) ||
      slots.has(name) ||
      typeof top !== "number" ||
      typeof left !== "number" ||
      typeof width !== "number" ||
      ![top, left, width].every(
        (n) => Number.isFinite(n) && n >= 0 && n <= 8192,
      )
    )
      continue;
    slots.set(name, { name, top, left, width });
  }
  return [...slots.values()];
}
