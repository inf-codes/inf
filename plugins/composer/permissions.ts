import type { Snapshot } from "@inf.codes/ui-runtime";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

export type Permission = "workspace-write" | "read-only" | "full" | "auto";

// Only trusted views run in the shared WebView. Keep this key out of the
// synced preference allowlist and never import a grant from draft data.
// Include the route so a peer reporting a local identity can't reuse it.
export function permissionKey(
  identity: Snapshot["identity"] | undefined,
  peer: string | null,
) {
  if (!identity?.networkId || !identity.nodeId) return;
  const { networkId, nodeId, deviceId } = identity;
  return `inf.composer.codex.permissions.v1:${JSON.stringify([networkId, nodeId, deviceId, peer])}`;
}

const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  window.addEventListener("storage", notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", notify);
  };
}
const readOnly = () => "read-only" as const;

export function useCodexPermission(key: string | undefined, enabled: boolean) {
  const active = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    active.current = enabled ? key : undefined;
    return () => {
      active.current = undefined;
    };
  }, [key, enabled]);

  function read(): Permission {
    try {
      const saved = key && localStorage.getItem(key);
      if (saved === "full" || saved === "auto" || saved === "workspace-write")
        return saved;
    } catch {
      // Storage may be unavailable in a restricted WebView.
    }
    return "read-only";
  }
  const value = useSyncExternalStore(subscribe, read, readOnly);
  // An RPC may finish after a disconnect, navigation or revocation in
  // another window. Check storage at dispatch, before its event arrives.
  function current() {
    return !!key && active.current === key && read() === value;
  }
  function save(next: Permission) {
    if (!key || !current()) return false;
    try {
      if (next === "read-only") localStorage.removeItem(key);
      else localStorage.setItem(key, next);
    } catch {
      return false;
    }
    for (const notify of listeners) notify();
    return read() === next;
  }
  return { value, current, save };
}
